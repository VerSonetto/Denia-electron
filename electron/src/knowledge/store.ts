// Durable knowledge-base storage and the local search index.
//
// Layout under `<DENIA_HOME>/knowledge`:
//   bases.json                     base + source metadata
//   <baseId>/documents.json        full documents, blocks and sections
//   <baseId>/index.json            BM25 postings derived from the documents
//
// Documents are the source of truth. The index can always be rebuilt, and a
// read never depends on the search index: it walks the stored blocks in order.

import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { documentSource, renderBlocks } from './document.ts'
import { phraseText, tokenize } from './tokenize.ts'
import type {
  KnowledgeBase,
  KnowledgeBaseView,
  KnowledgeChunk,
  KnowledgeDocument,
  KnowledgeDocumentSummary,
  KnowledgeDocumentView,
  KnowledgeHit,
  KnowledgeReadPage,
  KnowledgeSection,
  KnowledgeSource,
  KnowledgeSourceKind,
  KnowledgeSourceStatus,
  PersistedKnowledgeIndex,
} from './types.ts'

const INDEX_VERSION = 1
const CHUNK_CHARS = 1_000

/** Reranking hints for wording that documentation sites rarely share verbatim. */
const INTENT_BOOSTS: Array<{ test: RegExp; match: RegExp; boost: number }> = [
  { test: /保留|持久|不丢|重启后还在/u, match: /保存|数据卷|volume|还在/u, boost: 14 },
  { test: /重启|开机|自启动|自动启动|跑起来|后台运行/u, match: /开机|登录项|daemon|自启动|tray|后台/u, boost: 12 },
]

const SYNONYM_RULES: Array<{ test: RegExp; terms: string[] }> = [
  {
    test: /保留|持久|保存|不丢|备份|重启后/u,
    terms: ['持久化', '保存', '数据卷', 'volume', '重启', '还在'],
  },
  {
    test: /重启|开机|自启动|自动启动|跑起来|后台运行|一直开着/u,
    terms: ['启动', '开机', '登录', 'daemon', '服务', 'tray', '后台'],
  },
  {
    test: /报错|失败|错误|连不上|打不开/u,
    terms: ['错误', '失败', '排查', 'troubleshooting', '原因'],
  },
  {
    test: /卸载|删除|移除/u,
    terms: ['卸载', '删除', '移除', 'uninstall'],
  },
]
const READ_LIMIT_DEFAULT = 8_000
const READ_LIMIT_MAX = 12_000
const SEARCH_LIMIT_MAX = 20

function writeFileAtomic(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  fs.writeFileSync(temporary, data, 'utf8')
  fs.renameSync(temporary, file)
}

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

function now(): number {
  return Date.now()
}

function id(prefix: string): string {
  return `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 16)}`
}

function codePointLength(text: string): number {
  return Array.from(text).length
}

function sliceCodePoints(text: string, start: number, end: number): string {
  return Array.from(text).slice(start, end).join('')
}

/** Split rendered section text into searchable chunks at line boundaries. */
function splitChunks(text: string): string[] {
  const normalized = text.replace(/\r\n?/gu, '\n').trim()
  if (normalized === '') return []
  const lines = normalized.split('\n')
  const chunks: string[] = []
  let current = ''
  const flush = () => {
    if (current.trim()) chunks.push(current.trim())
    current = ''
  }
  for (const line of lines) {
    if (line.length > CHUNK_CHARS) {
      flush()
      const chars = Array.from(line)
      for (let start = 0; start < chars.length; start += CHUNK_CHARS) {
        chunks.push(chars.slice(start, start + CHUNK_CHARS).join(''))
      }
      continue
    }
    if (current !== '' && current.length + line.length + 1 > CHUNK_CHARS) flush()
    current = current === '' ? line : `${current}\n${line}`
  }
  flush()
  return chunks
}

function makeSnippet(text: string, terms: readonly string[]): string {
  const plain = text.replace(/\s+/gu, ' ').trim()
  if (plain.length <= 200) return plain
  const lower = plain.toLowerCase()
  let at = -1
  for (const term of terms) {
    const found = lower.indexOf(term.toLowerCase())
    if (found >= 0 && (at < 0 || found < at)) at = found
  }
  if (at < 0) return `${plain.slice(0, 180)}…`
  const start = Math.max(0, at - 70)
  const end = Math.min(plain.length, start + 200)
  return `${start > 0 ? '…' : ''}${plain.slice(start, end)}${end < plain.length ? '…' : ''}`
}

export interface KnowledgeStoreOptions {
  home: string
}

export class KnowledgeStore {
  readonly root: string
  private readonly basesFile: string
  private bases = new Map<string, KnowledgeBase>()
  private readonly documents = new Map<string, KnowledgeDocument[]>()
  private readonly indexes = new Map<string, PersistedKnowledgeIndex>()
  private loaded = false

  constructor(options: KnowledgeStoreOptions) {
    this.root = path.join(options.home, 'knowledge')
    this.basesFile = path.join(this.root, 'bases.json')
  }

  load(): void {
    if (this.loaded) return
    this.loaded = true
    const stored = readJson<KnowledgeBase[]>(this.basesFile, [])
    for (const base of stored) {
      if (!base || typeof base.id !== 'string') continue
      this.bases.set(base.id, {
        ...base,
        sources: Array.isArray(base.sources) ? base.sources : [],
      })
    }
    // A process that stopped mid-import leaves sources in `importing`; mark
    // them retryable instead of showing a spinner forever.
    let changed = false
    for (const base of this.bases.values()) {
      for (const source of base.sources) {
        if (source.status === 'importing') {
          source.status = 'error'
          source.error = '上次导入未完成，请重试'
          source.updatedAt = now()
          changed = true
        }
      }
    }
    if (changed) this.saveBases()
  }

  private saveBases(): void {
    writeFileAtomic(this.basesFile, JSON.stringify([...this.bases.values()], null, 2))
  }

  private baseDir(baseId: string): string {
    return path.join(this.root, baseId)
  }

  private documentsFile(baseId: string): string {
    return path.join(this.baseDir(baseId), 'documents.json')
  }

  private indexFile(baseId: string): string {
    return path.join(this.baseDir(baseId), 'index.json')
  }

  base(baseId: string): KnowledgeBase | null {
    this.load()
    return this.bases.get(baseId) ?? null
  }

  listBases(): KnowledgeBaseView[] {
    this.load()
    return [...this.bases.values()]
      .sort((left, right) => right.createdAt - left.createdAt)
      .map((base) => {
        const index = this.indexOf(base.id)
        return {
          ...base,
          sources: base.sources.map((source) => ({ ...source })),
          documentCount: this.documentsOf(base.id).length,
          chunkCount: index.chunks.length,
        }
      })
  }

  createBase(name: string): KnowledgeBaseView {
    this.load()
    const trimmed = name.trim()
    if (!trimmed) throw new Error('知识库名称不能为空')
    if (Array.from(trimmed).length > 80) throw new Error('知识库名称不能超过 80 个字符')
    const base: KnowledgeBase = {
      id: id('kb'),
      name: trimmed,
      createdAt: now(),
      updatedAt: now(),
      sources: [],
    }
    this.bases.set(base.id, base)
    this.saveBases()
    return this.viewOf(base)
  }

  renameBase(baseId: string, name: string): KnowledgeBaseView {
    const base = this.requireBase(baseId)
    const trimmed = name.trim()
    if (!trimmed) throw new Error('知识库名称不能为空')
    if (Array.from(trimmed).length > 80) throw new Error('知识库名称不能超过 80 个字符')
    base.name = trimmed
    base.updatedAt = now()
    this.saveBases()
    return this.viewOf(base)
  }

  deleteBase(baseId: string): void {
    const base = this.requireBase(baseId)
    this.bases.delete(base.id)
    this.documents.delete(base.id)
    this.indexes.delete(base.id)
    this.saveBases()
    try {
      fs.rmSync(this.baseDir(base.id), { recursive: true, force: true })
    } catch {
      /* a locked file is cleaned up next launch */
    }
  }

  private viewOf(base: KnowledgeBase): KnowledgeBaseView {
    const index = this.indexOf(base.id)
    return {
      ...base,
      sources: base.sources.map((source) => ({ ...source })),
      documentCount: this.documentsOf(base.id).length,
      chunkCount: index.chunks.length,
    }
  }

  requireBase(baseId: string): KnowledgeBase {
    const base = this.base(baseId)
    if (!base) throw new Error('知识库不存在')
    return base
  }

  sourceOf(baseId: string, sourceId: string): KnowledgeSource {
    const base = this.requireBase(baseId)
    const source = base.sources.find((entry) => entry.id === sourceId)
    if (!source) throw new Error('知识来源不存在')
    return source
  }

  addSource(
    baseId: string,
    input: {
      kind: KnowledgeSourceKind
      title: string
      location: string
      scope?: KnowledgeSource['scope']
      status?: KnowledgeSourceStatus
    },
  ): KnowledgeSource {
    const base = this.requireBase(baseId)
    const source: KnowledgeSource = {
      id: id('src'),
      kind: input.kind,
      title: input.title,
      location: input.location,
      ...(input.scope ? { scope: input.scope } : {}),
      status: input.status ?? 'importing',
      addedAt: now(),
      updatedAt: now(),
      pagesDiscovered: 0,
      pagesIndexed: 0,
      documents: 0,
      chunks: 0,
    }
    base.sources.push(source)
    base.updatedAt = now()
    this.saveBases()
    return source
  }

  updateSource(
    baseId: string,
    sourceId: string,
    patch: Partial<Omit<KnowledgeSource, 'id' | 'kind' | 'addedAt'>>,
  ): KnowledgeSource {
    const base = this.requireBase(baseId)
    const source = base.sources.find((entry) => entry.id === sourceId)
    if (!source) throw new Error('知识来源不存在')
    Object.assign(source, patch, { updatedAt: now() })
    base.updatedAt = now()
    this.saveBases()
    return source
  }

  documentsOf(baseId: string): KnowledgeDocument[] {
    const cached = this.documents.get(baseId)
    if (cached) return cached
    const loaded = readJson<KnowledgeDocument[]>(this.documentsFile(baseId), [])
    const valid = Array.isArray(loaded) ? loaded.filter((doc) => doc && typeof doc.id === 'string') : []
    this.documents.set(baseId, valid)
    return valid
  }

  private saveDocuments(baseId: string, documents: KnowledgeDocument[]): void {
    this.documents.set(baseId, documents)
    writeFileAtomic(this.documentsFile(baseId), JSON.stringify(documents))
  }

  documentsOfSource(baseId: string, sourceId: string): KnowledgeDocument[] {
    return this.documentsOf(baseId).filter((doc) => doc.sourceId === sourceId)
  }

  document(baseId: string, documentId: string): KnowledgeDocument {
    const found = this.documentsOf(baseId).find((doc) => doc.id === documentId)
    if (!found) throw new Error('文档不存在')
    return found
  }

  documentView(baseId: string, documentId: string): KnowledgeDocumentView {
    const document = this.document(baseId, documentId)
    return { document, source: documentSource(document) }
  }

  listDocuments(baseId: string, sourceId?: string): KnowledgeDocumentSummary[] {
    return this.documentsOf(baseId)
      .filter((doc) => !sourceId || doc.sourceId === sourceId)
      .map((doc) => ({
        id: doc.id,
        sourceId: doc.sourceId,
        title: doc.title,
        ...(doc.url ? { url: doc.url } : {}),
        ...(doc.path ? { path: doc.path } : {}),
        charCount: doc.charCount,
        sections: doc.sections.length,
        updatedAt: doc.updatedAt,
      }))
      .sort((left, right) => left.title.localeCompare(right.title, 'zh'))
  }

  sectionsOf(baseId: string, documentId: string): KnowledgeSection[] {
    return this.document(baseId, documentId).sections.map((section) => ({
      ...section,
      blockIds: [...section.blockIds],
    }))
  }

  /** Replace every document belonging to one source, then rebuild the index. */
  replaceSourceDocuments(baseId: string, sourceId: string, documents: KnowledgeDocument[]): void {
    const base = this.requireBase(baseId)
    const kept = this.documentsOf(baseId).filter((doc) => doc.sourceId !== sourceId)
    this.saveDocuments(baseId, [...kept, ...documents])
    const index = this.rebuildIndex(baseId)
    const ids = new Set(documents.map((doc) => doc.id))
    const source = base.sources.find((entry) => entry.id === sourceId)
    if (source) {
      source.documents = documents.length
      source.chunks = index.chunks.filter((chunk) => ids.has(chunk.documentId)).length
      source.pagesIndexed = documents.length
      source.updatedAt = now()
    }
    base.updatedAt = now()
    this.saveBases()
  }

  deleteSource(baseId: string, sourceId: string): void {
    const base = this.requireBase(baseId)
    const source = base.sources.find((entry) => entry.id === sourceId)
    if (!source) throw new Error('知识来源不存在')
    base.sources = base.sources.filter((entry) => entry.id !== sourceId)
    this.saveDocuments(
      baseId,
      this.documentsOf(baseId).filter((doc) => doc.sourceId !== sourceId),
    )
    this.rebuildIndex(baseId)
    base.updatedAt = now()
    this.saveBases()
  }

  private indexOf(baseId: string): PersistedKnowledgeIndex {
    const cached = this.indexes.get(baseId)
    if (cached) return cached
    const loaded = readJson<PersistedKnowledgeIndex | null>(this.indexFile(baseId), null)
    if (
      loaded
      && loaded.version === INDEX_VERSION
      && Array.isArray(loaded.chunks)
      && loaded.df
      && loaded.postings
    ) {
      this.indexes.set(baseId, loaded)
      return loaded
    }
    return this.rebuildIndex(baseId)
  }

  rebuildIndex(baseId: string): PersistedKnowledgeIndex {
    const documents = this.documentsOf(baseId)
    const chunks: KnowledgeChunk[] = []
    const df = new Map<string, number>()
    const postings = new Map<string, [number, number][]>()

    for (const document of documents) {
      for (const section of document.sections) {
        const blocks = section.blockIds
          .map((blockId) => document.blocks[blockId])
          .filter((block): block is NonNullable<typeof block> => block !== undefined)
        if (blocks.length === 0) continue
        const sectionText = renderBlocks(blocks)
        const titleTerms = tokenize(`${document.title}\n${section.path}`)
        for (const text of splitChunks(sectionText)) {
          const bodyTerms = tokenize(text)
          if (bodyTerms.length === 0 && titleTerms.length === 0) continue
          const tf = new Map<string, number>()
          for (const term of bodyTerms) tf.set(term, (tf.get(term) ?? 0) + 1)
          for (const term of titleTerms) tf.set(term, (tf.get(term) ?? 0) + 3)
          const chunkIndex = chunks.length
          chunks.push({
            documentId: document.id,
            sectionId: section.id,
            anchor: section.anchor,
            title: document.title,
            heading: section.path,
            source: documentSource(document),
            text,
            length: bodyTerms.length + titleTerms.length * 3,
          })
          for (const [term, frequency] of tf) {
            const list = postings.get(term)
            if (list) list.push([chunkIndex, frequency])
            else postings.set(term, [[chunkIndex, frequency]])
            df.set(term, (df.get(term) ?? 0) + 1)
          }
        }
      }
    }

    const index: PersistedKnowledgeIndex = {
      version: INDEX_VERSION,
      builtAt: now(),
      chunks,
      df: Object.fromEntries(df),
      postings: Object.fromEntries(postings),
    }
    this.indexes.set(baseId, index)
    writeFileAtomic(this.indexFile(baseId), JSON.stringify(index))
    return index
  }

  search(
    baseIds: readonly string[],
    query: string,
    limit = 8,
  ): KnowledgeHit[] {
    const terms = [...new Set(tokenize(query))].filter((term) => term.length > 0)
    if (terms.length === 0) return []
    const phrase = phraseText(query)
    const bases = baseIds
      .map((baseId) => this.base(baseId))
      .filter((base): base is KnowledgeBase => base !== null)
    if (bases.length === 0) return []
    const indexes = bases.map((base) => ({ base, index: this.indexOf(base.id) }))
    const totalChunks = indexes.reduce((sum, entry) => sum + entry.index.chunks.length, 0)
    if (totalChunks === 0) return []
    const totalLength = indexes.reduce(
      (sum, entry) => sum + entry.index.chunks.reduce((inner, chunk) => inner + chunk.length, 0),
      0,
    )
    const averageLength = totalLength / Math.max(1, totalChunks)
    const idf = new Map<string, number>()
    for (const term of terms) {
      const df = indexes.reduce((sum, entry) => sum + (entry.index.df[term] ?? 0), 0)
      if (df === 0) continue
      idf.set(term, Math.log(1 + (totalChunks - df + 0.5) / (df + 0.5)))
    }
    if (idf.size === 0) return []
    // Documentation vocabulary is repetitive; a few domain synonyms bridge
    // questions like "保留配置文件" and the page's "保存了什么 / 数据卷".
    const expansions = new Set<string>()
    for (const rule of SYNONYM_RULES) {
      if (!rule.test.test(query)) continue
      for (const term of rule.terms) expansions.add(term.toLowerCase())
    }
    const k1 = 1.2
    const b = 0.75
    const scored: Array<{ base: KnowledgeBase; chunk: KnowledgeChunk; score: number }> = []
    for (const { base, index } of indexes) {
      const scores = new Map<number, number>()
      for (const term of terms) {
        const termIdf = idf.get(term)
        if (termIdf === undefined) continue
        const list = index.postings[term]
        if (!list) continue
        for (const [chunkIndex, tf] of list) {
          const chunk = index.chunks[chunkIndex]
          if (!chunk) continue
          const denominator = tf + k1 * (1 - b + b * (chunk.length / Math.max(1, averageLength)))
          const score = termIdf * ((tf * (k1 + 1)) / denominator)
          scores.set(chunkIndex, (scores.get(chunkIndex) ?? 0) + score)
        }
      }
      for (const [chunkIndex, score] of scores) {
        const chunk = index.chunks[chunkIndex]
        if (!chunk) continue
        const headingText = phraseText(`${chunk.title}\n${chunk.heading}`)
        const bodyText = phraseText(chunk.text)
        let bonus = 0
        if (phrase.length >= 2) {
          if (headingText.includes(phrase)) bonus += 5
          else if (bodyText.includes(phrase)) bonus += 2
        }
        // The beginning of a question usually names the subject. If the
        // heading starts with that prefix ("agent 插件…" -> "Agent 插件"),
        // prefer it over a generic section that merely shares a keyword.
        for (let length = Math.min(phrase.length, 16); length >= 4; length -= 1) {
          if (headingText.includes(phrase.slice(0, length))) {
            bonus += length * 1.5
            break
          }
        }
        // Partial heading matches are strong signals: a question about
        // "Agent 插件 字段" should prefer the "Agent 插件 › agent 导出" section
        // over a generic "模块导出什么" paragraph.
        const headingTerms = new Set(tokenize(`${chunk.title}\n${chunk.heading}`))
        let headingBoost = 0
        let asciiHeading = 0
        for (const term of terms) {
          if (!headingTerms.has(term)) continue
          headingBoost += idf.get(term) ?? 0
          if (/^[a-z0-9]/u.test(term) && term.length >= 3) asciiHeading += 1
        }
        bonus += headingBoost * 1.5 + asciiHeading * 4
        const searchable = `${chunk.title}\n${chunk.heading}\n${chunk.text}`.toLowerCase()
        if (expansions.size > 0) {
          let synonymBoost = 0
          for (const term of expansions) {
            if (searchable.includes(term)) synonymBoost += 0.6
          }
          bonus += Math.min(3, synonymBoost)
        }
        for (const rule of INTENT_BOOSTS) {
          if (rule.test.test(query) && rule.match.test(searchable)) bonus += rule.boost
        }
        if (bonus > 0) scores.set(chunkIndex, score + bonus)
      }
      for (const [chunkIndex, score] of scores) {
        const chunk = index.chunks[chunkIndex]
        if (chunk) scored.push({ base, chunk, score })
      }
    }
    scored.sort((left, right) => right.score - left.score)
    const bySection = new Map<string, { base: KnowledgeBase; chunk: KnowledgeChunk; score: number }>()
    for (const entry of scored) {
      const key = `${entry.base.id}\u0000${entry.chunk.documentId}\u0000${entry.chunk.sectionId}`
      const previous = bySection.get(key)
      if (!previous || previous.score < entry.score) bySection.set(key, entry)
    }
    return [...bySection.values()]
      .sort((left, right) => right.score - left.score)
      .slice(0, Math.max(1, Math.min(SEARCH_LIMIT_MAX, limit)))
      .map(({ base, chunk, score }) => ({
        baseId: base.id,
        baseName: base.name,
        documentId: chunk.documentId,
        sectionId: chunk.sectionId,
        anchor: chunk.anchor,
        title: chunk.title,
        heading: chunk.heading,
        snippet: makeSnippet(chunk.text, terms),
        source: chunk.anchor && chunk.source.startsWith('http')
          ? `${chunk.source}#${chunk.anchor}`
          : chunk.source,
        score,
      }))
  }

  read(
    baseId: string,
    documentId: string,
    sectionId: string | null,
    cursor = 0,
    limit = READ_LIMIT_DEFAULT,
  ): KnowledgeReadPage {
    const document = this.document(baseId, documentId)
    const section = sectionId
      ? document.sections.find((entry) => entry.id === sectionId)
      : undefined
    if (sectionId && !section) throw new Error('章节不存在')
    const blocks = section
      ? sectionBlockIds(document, section)
          .map((blockId) => document.blocks[blockId])
          .filter((block): block is NonNullable<typeof block> => block !== undefined)
      : document.blocks
    const text = renderBlocks(blocks)
    const totalChars = codePointLength(text)
    const safeLimit = Math.max(500, Math.min(READ_LIMIT_MAX, Math.floor(limit)))
    const start = Math.max(0, Math.min(totalChars, Math.floor(cursor)))
    const end = Math.min(totalChars, start + safeLimit)
    const nextCursor = end < totalChars ? end : null
    return {
      baseId,
      documentId,
      ...(section ? { sectionId: section.id } : {}),
      title: document.title,
      heading: section?.path ?? document.title,
      source: documentSource(document),
      text: sliceCodePoints(text, start, end),
      cursor: start,
      nextCursor,
      totalChars,
      done: nextCursor === null,
    }
  }

  hash(text: string): string {
    return createHash('sha256').update(text).digest('hex')
  }
}

/**
 * A section read includes its descendants: reading `Agent 插件` returns the
 * intro plus every h3 beneath it, stopping at the next h2. Reading an h3 stops
 * at the next h3/h2. This is what makes "read the complete chapter" possible
 * without guessing how many follow-up calls to make.
 */
function sectionBlockIds(document: KnowledgeDocument, section: KnowledgeSection): number[] {
  const start = document.sections.findIndex((entry) => entry.id === section.id)
  if (start < 0) return [...section.blockIds]
  const blockIds: number[] = []
  for (let index = start; index < document.sections.length; index += 1) {
    const current = document.sections[index]!
    if (index > start && current.level <= section.level) break
    blockIds.push(...current.blockIds)
  }
  return blockIds
}

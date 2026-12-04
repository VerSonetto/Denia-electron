// Import orchestration: Markdown batches and documentation-site crawling.
//
// Crawling is intentionally conservative: same origin, a bounded page count,
// a small concurrency window, robots.txt, and a clear per-source error report.
// Everything is stored locally; no knowledge content leaves the machine.

import fs from 'node:fs'
import path from 'node:path'

import { htmlDocument } from './html.ts'
import { parseMarkdown } from './markdown.ts'
import { KnowledgeStore } from './store.ts'
import type {
  KnowledgeBaseView,
  KnowledgeDocument,
  KnowledgeMarkdownFile,
  KnowledgeScope,
  KnowledgeSource,
} from './types.ts'

const MAX_PAGES = 200
const MAX_PAGE_BYTES = 2_500_000
const MAX_MARKDOWN_BYTES = 2_000_000
const MAX_MARKDOWN_TOTAL_BYTES = 20_000_000
const FETCH_TIMEOUT_MS = 15_000
const CONCURRENCY = 3
const REQUEST_GAP_MS = 120
const USER_AGENT = 'DeniaKnowledgeBot/0.1 (+https://denia.local; local desktop knowledge import)'

interface CrawlPage {
  url: string
  document: KnowledgeDocument
}

interface CrawlResult {
  documents: KnowledgeDocument[]
  discovered: number
  errors: string[]
  title: string
}

interface RobotsRules {
  allows(pathname: string): boolean
}

export interface KnowledgeServiceOptions {
  home: string
  onChange?: (event: { type: 'knowledge-updated'; baseId?: string }) => void
}

export class KnowledgeService {
  readonly store: KnowledgeStore
  private readonly onChange: ((event: { type: 'knowledge-updated'; baseId?: string }) => void) | undefined
  private readonly controllers = new Map<string, AbortController>()

  constructor(options: KnowledgeServiceOptions) {
    this.store = new KnowledgeStore({ home: options.home })
    this.store.load()
    this.onChange = options.onChange
  }

  private notify(baseId?: string): void {
    try {
      this.onChange?.({ type: 'knowledge-updated', ...(baseId ? { baseId } : {}) })
    } catch {
      /* listeners must not break an import */
    }
  }

  list(): KnowledgeBaseView[] {
    return this.store.listBases()
  }

  create(name: string): KnowledgeBaseView {
    const base = this.store.createBase(name)
    this.notify(base.id)
    return base
  }

  rename(baseId: string, name: string): KnowledgeBaseView {
    const base = this.store.renameBase(baseId, name)
    this.notify(baseId)
    return base
  }

  remove(baseId: string): void {
    const base = this.store.base(baseId)
    if (base) {
      // A delete during a crawl must stop the crawl first; otherwise its
      // progress callback would keep writing into a base that no longer exists.
      for (const source of base.sources) {
        this.controllers.get(source.id)?.abort()
        this.controllers.delete(source.id)
      }
    }
    this.store.deleteBase(baseId)
    this.notify(baseId)
  }

  /** Ignore updates for a base/source removed while an import was in flight. */
  private updateSource(
    baseId: string,
    sourceId: string,
    patch: Parameters<KnowledgeStore['updateSource']>[2],
  ): void {
    try {
      this.store.updateSource(baseId, sourceId, patch)
    } catch {
      /* base or source was deleted */
    }
  }

  private rawFile(baseId: string, sourceId: string): string {
    return path.join(this.store.root, baseId, 'raw', `${sourceId}.md`)
  }

  importMarkdown(baseId: string, files: KnowledgeMarkdownFile[]): KnowledgeSource[] {
    this.store.requireBase(baseId)
    if (!Array.isArray(files) || files.length === 0) throw new Error('请选择至少一个 Markdown 文件')
    if (files.length > 100) throw new Error('一次最多导入 100 个 Markdown 文件')
    let total = 0
    const accepted: KnowledgeMarkdownFile[] = []
    for (const file of files) {
      const name = typeof file?.name === 'string' ? file.name.trim() : ''
      const text = typeof file?.text === 'string' ? file.text : ''
      if (!name || !/\.(md|markdown|mdx)$/iu.test(name)) {
        throw new Error(`只支持 .md / .markdown 文件：${name || '(未命名)'}`)
      }
      const bytes = Buffer.byteLength(text, 'utf8')
      if (bytes === 0) throw new Error(`文件为空：${name}`)
      if (bytes > MAX_MARKDOWN_BYTES) throw new Error(`文件超过 2 MB：${name}`)
      total += bytes
      if (total > MAX_MARKDOWN_TOTAL_BYTES) throw new Error('本次导入合计超过 20 MB')
      accepted.push({ name, text })
    }
    const sources: KnowledgeSource[] = []
    for (const file of accepted) {
      const source = this.store.addSource(baseId, {
        kind: 'markdown',
        title: file.name,
        location: file.name,
        status: 'importing',
      })
      const raw = this.rawFile(baseId, source.id)
      fs.mkdirSync(path.dirname(raw), { recursive: true })
      fs.writeFileSync(raw, file.text, 'utf8')
      sources.push(source)
      void this.runMarkdown(baseId, source.id)
    }
    this.notify(baseId)
    return sources
  }

  addWeb(baseId: string, rawUrl: string, scope: KnowledgeScope): KnowledgeSource {
    this.store.requireBase(baseId)
    let url: URL
    try {
      url = new URL(rawUrl.trim())
    } catch {
      throw new Error('请输入完整的 http(s) 地址')
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('只支持 http(s) 地址')
    }
    const source = this.store.addSource(baseId, {
      kind: 'web',
      title: url.hostname,
      location: url.toString(),
      scope,
      status: 'importing',
    })
    this.notify(baseId)
    void this.runWeb(baseId, source.id)
    return source
  }

  retry(baseId: string, sourceId: string): KnowledgeSource {
    const source = this.store.sourceOf(baseId, sourceId)
    if (source.status === 'importing') throw new Error('这个来源正在导入')
    this.store.updateSource(baseId, sourceId, {
      status: 'importing',
      error: undefined,
      pagesDiscovered: 0,
      pagesIndexed: 0,
    })
    if (source.kind === 'markdown') void this.runMarkdown(baseId, sourceId)
    else void this.runWeb(baseId, sourceId)
    this.notify(baseId)
    return this.store.sourceOf(baseId, sourceId)
  }

  cancel(baseId: string, sourceId: string): void {
    const source = this.store.sourceOf(baseId, sourceId)
    if (source.status !== 'importing') return
    this.controllers.get(sourceId)?.abort()
    this.store.updateSource(baseId, sourceId, {
      status: 'error',
      error: '已取消导入',
    })
    this.notify(baseId)
  }

  removeSource(baseId: string, sourceId: string): void {
    this.controllers.get(sourceId)?.abort()
    this.controllers.delete(sourceId)
    const source = this.store.sourceOf(baseId, sourceId)
    this.store.deleteSource(baseId, sourceId)
    if (source.kind === 'markdown') {
      try {
        fs.rmSync(this.rawFile(baseId, sourceId), { force: true })
      } catch {
        /* best effort */
      }
    }
    this.notify(baseId)
  }

  dispose(): void {
    for (const controller of this.controllers.values()) controller.abort()
    this.controllers.clear()
  }

  private async runMarkdown(baseId: string, sourceId: string): Promise<void> {
    const source = this.store.sourceOf(baseId, sourceId)
    try {
      const raw = this.rawFile(baseId, sourceId)
      const text = fs.readFileSync(raw, 'utf8')
      const document = parseMarkdown({
        id: this.store.hash(`${baseId}\u0000${sourceId}\u0000${text}`).slice(0, 24),
        sourceId,
        name: source.title,
        text,
      })
      const existing = this.store
        .documentsOf(baseId)
        .filter((doc) => doc.sourceId !== sourceId)
        .find((doc) => doc.hash === document.hash)
      if (existing) {
        this.updateSource(baseId, sourceId, {
          status: 'error',
          error: `内容与已有文档重复：${existing.title}`,
          pagesDiscovered: 1,
          pagesIndexed: 0,
        })
        this.notify(baseId)
        return
      }
      this.store.replaceSourceDocuments(baseId, sourceId, [document])
      this.updateSource(baseId, sourceId, {
        status: 'ready',
        error: undefined,
        pagesDiscovered: 1,
        pagesIndexed: 1,
      })
    } catch (error) {
      this.updateSource(baseId, sourceId, {
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      this.notify(baseId)
    }
  }

  private async runWeb(baseId: string, sourceId: string): Promise<void> {
    const source = this.store.sourceOf(baseId, sourceId)
    const controller = new AbortController()
    this.controllers.set(sourceId, controller)
    let lastReport = 0
    try {
      const result = await crawlDocumentation(
        source.location,
        source.scope ?? 'auto',
        controller.signal,
        (progress) => {
          const now = Date.now()
          if (now - lastReport < 600 && progress.indexed < progress.discovered) return
          lastReport = now
          this.updateSource(baseId, sourceId, {
            pagesDiscovered: progress.discovered,
            pagesIndexed: progress.indexed,
          })
          this.notify(baseId)
        },
      )
      for (const document of result.documents) document.sourceId = sourceId
      const existingHashes = new Set(
        this.store
          .documentsOf(baseId)
          .filter((doc) => doc.sourceId !== sourceId)
          .map((doc) => doc.hash),
      )
      const documents = result.documents.filter((doc) => {
        if (existingHashes.has(doc.hash)) return false
        existingHashes.add(doc.hash)
        return true
      })
      if (documents.length === 0) {
        throw new Error(result.errors[0] ?? '没有提取到可索引的正文')
      }
      this.store.replaceSourceDocuments(baseId, sourceId, documents)
      const failed = result.errors.length
      this.updateSource(baseId, sourceId, {
        title: result.title || source.title,
        status: failed > 0 ? 'partial' : 'ready',
        error: failed > 0 ? `${failed} 个页面未能导入：${result.errors.slice(0, 3).join('；')}` : undefined,
        pagesDiscovered: result.discovered,
        pagesIndexed: documents.length,
      })
    } catch (error) {
      const message = controller.signal.aborted
        ? '已取消导入'
        : error instanceof Error ? error.message : String(error)
      this.updateSource(baseId, sourceId, {
        status: 'error',
        error: message,
        pagesIndexed: 0,
      })
    } finally {
      this.controllers.delete(sourceId)
      this.notify(baseId)
    }
  }
}

/* ------------------------------------------------------------------ */
/* Web discovery and extraction                                        */
/* ------------------------------------------------------------------ */

async function fetchText(url: string, signal: AbortSignal, maxBytes = MAX_PAGE_BYTES): Promise<{
  url: string
  text: string
  contentType: string
}> {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
    headers: {
      'user-agent': USER_AGENT,
      accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
    },
    redirect: 'follow',
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const text = await response.text()
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('页面超过大小上限')
  return {
    url: response.url || url,
    text,
    contentType: response.headers.get('content-type') ?? '',
  }
}

function parseRobots(text: string): RobotsRules {
  const rules: Array<{ allow: boolean; path: string }> = []
  let applies = false
  for (const rawLine of text.split(/\r?\n/gu)) {
    const line = rawLine.replace(/#.*$/u, '').trim()
    if (!line) continue
    const separator = line.indexOf(':')
    if (separator < 0) continue
    const key = line.slice(0, separator).trim().toLowerCase()
    const value = line.slice(separator + 1).trim()
    if (key === 'user-agent') {
      applies = value === '*' || /denia/iu.test(value)
      continue
    }
    if (!applies) continue
    if (key === 'disallow' || key === 'allow') {
      if (value) rules.push({ allow: key === 'allow', path: value })
    }
  }
  return {
    allows(pathname: string): boolean {
      let best = 0
      let allowed = true
      for (const rule of rules) {
        if (!pathname.startsWith(rule.path)) continue
        const length = rule.path.length
        if (length > best || (length === best && rule.allow)) {
          best = length
          allowed = rule.allow
        }
      }
      return allowed
    },
  }
}

async function loadRobots(origin: string, signal: AbortSignal): Promise<RobotsRules> {
  try {
    const robots = await fetchText(`${origin}/robots.txt`, signal, 200_000)
    return parseRobots(robots.text)
  } catch {
    // No robots.txt (or unreachable) means no published restrictions.
    return { allows: () => true }
  }
}

function xmlText(text: string): string {
  return text
    .replace(/&amp;/gu, '&')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'")
}

async function readSitemap(url: string, signal: AbortSignal, depth = 0): Promise<string[]> {
  if (depth > 2) return []
  let body: string
  try {
    body = (await fetchText(url, signal, 5_000_000)).text
  } catch {
    return []
  }
  const locations = [...body.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/giu)]
    .map((match) => xmlText(match[1]!.trim()))
    .filter(Boolean)
  if (/<sitemapindex[\s>]/iu.test(body)) {
    const nested = await Promise.all(
      locations.slice(0, 5).map((child) => readSitemap(child, signal, depth + 1)),
    )
    return nested.flat()
  }
  return locations
}

function normalizePageUrl(raw: string, base: string): string | null {
  try {
    const url = new URL(raw, base)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    url.hash = ''
    if (/\.(?:png|jpe?g|gif|webp|svg|ico|css|js|mjs|json|xml|zip|gz|pdf|mp4|webm|woff2?|ttf)$/iu.test(url.pathname)) {
      return null
    }
    return url.toString()
  } catch {
    return null
  }
}

function pageLinks(html: string, base: string): string[] {
  const links: string[] = []
  for (const match of html.matchAll(/href\s*=\s*(?:"([^"]*)"|'([^']*)')/giu)) {
    const raw = match[1] ?? match[2] ?? ''
    if (!raw || raw.startsWith('#') || /^(?:mailto|tel|javascript):/iu.test(raw)) continue
    const normalized = normalizePageUrl(raw, base)
    if (normalized) links.push(normalized)
  }
  return links
}

function scopePrefix(pathname: string): string {
  const trimmed = pathname.replace(/\/+$/u, '')
  return trimmed === '' ? '/' : trimmed
}

function inScope(url: URL, prefix: string): boolean {
  if (prefix === '/') return true
  return url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)
}

async function crawlDocumentation(
  entry: string,
  requestedScope: KnowledgeScope,
  signal: AbortSignal,
  onProgress: (progress: { discovered: number; indexed: number }) => void,
): Promise<CrawlResult> {
  const entryUrl = new URL(entry)
  const origin = entryUrl.origin
  const prefix = scopePrefix(entryUrl.pathname)
  const robots = await loadRobots(origin, signal)
  if (!robots.allows(entryUrl.pathname)) {
    throw new Error('robots.txt 不允许抓取这个地址')
  }

  const first = await fetchText(entryUrl.toString(), signal)
  if (!first.contentType.includes('html')) throw new Error('入口地址不是 HTML 页面')
  const firstDocument = htmlDocument({
    id: 'entry',
    sourceId: 'entry',
    url: first.url,
    html: first.text,
  })
  if (firstDocument.charCount < 80) throw new Error('入口页面没有可提取的正文')

  const sitemapUrls = await readSitemap(`${origin}/sitemap.xml`, signal)
  const sitemapInScope = sitemapUrls
    .map((raw) => normalizePageUrl(raw, origin))
    .filter((raw): raw is string => raw !== null)
    .filter((raw) => {
      const url = new URL(raw)
      return url.origin === origin && inScope(url, prefix)
    })

  let effectiveScope: KnowledgeScope = requestedScope
  if (requestedScope === 'auto') {
    effectiveScope = sitemapInScope.length >= 2 ? 'section' : 'page'
  }

  const candidates = new Set<string>()
  candidates.add(first.url)
  if (effectiveScope === 'page') {
    candidates.clear()
    candidates.add(first.url)
  } else {
    for (const raw of sitemapInScope) candidates.add(raw)
    // No sitemap (or a sparse one): discover pages by following links from
    // the entry. This keeps smaller docs sites importable without a sitemap.
    if (candidates.size <= 1) {
      const queue = [first.url]
      const seen = new Set(queue)
      while (queue.length > 0 && candidates.size < MAX_PAGES) {
        const current = queue.shift()!
        if (current !== first.url) candidates.add(current)
        let html = first.text
        if (current !== first.url) {
          try {
            const page = await fetchText(current, signal)
            if (!page.contentType.includes('html')) continue
            html = page.text
          } catch {
            continue
          }
        }
        for (const link of pageLinks(html, current)) {
          const url = new URL(link)
          if (url.origin !== origin || !inScope(url, prefix)) continue
          const normalized = url.toString()
          if (seen.has(normalized)) continue
          seen.add(normalized)
          queue.push(normalized)
          candidates.add(normalized)
          if (candidates.size >= MAX_PAGES) break
        }
      }
    }
  }

  const urls = [...candidates]
    .map((raw) => normalizePageUrl(raw, origin))
    .filter((raw): raw is string => raw !== null)
    .filter((raw) => {
      const url = new URL(raw)
      return url.origin === origin
        && (effectiveScope === 'page' ? raw === first.url : inScope(url, prefix))
        && robots.allows(url.pathname)
    })
    .slice(0, MAX_PAGES)

  const documents: KnowledgeDocument[] = []
  const errors: string[] = []
  const hashes = new Set<string>()
  let indexed = 0
  let nextIndex = 0
  let nextStart = Date.now()

  const indexPage = async (url: string): Promise<void> => {
    try {
      const page = url === first.url
        ? { url: first.url, text: first.text, contentType: first.contentType }
        : await fetchText(url, signal)
      if (!page.contentType.includes('html')) throw new Error('不是 HTML')
      const document = htmlDocument({
        id: `doc_${documents.length + 1}_${Buffer.from(url).toString('base64url').slice(0, 10)}`,
        sourceId: '',
        url: page.url,
        html: page.text,
      })
      if (document.charCount < 80) throw new Error('正文过少')
      if (hashes.has(document.hash)) return
      hashes.add(document.hash)
      document.id = `doc_${documents.length + 1}_${document.hash.slice(0, 12)}`
      documents.push(document)
      indexed += 1
      onProgress({ discovered: urls.length, indexed })
    } catch (error) {
      errors.push(`${url}：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    for (;;) {
      const index = nextIndex
      nextIndex += 1
      if (index >= urls.length) return
      const wait = Math.max(0, nextStart - Date.now())
      nextStart = Math.max(Date.now(), nextStart) + REQUEST_GAP_MS
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
      await indexPage(urls[index]!)
    }
  }))

  if (signal.aborted) throw new Error('已取消导入')
  return {
    documents,
    discovered: urls.length,
    errors,
    title: firstDocument.title,
  }
}

// Lightweight Markdown block parser for imported `.md` files.
//
// We do not need a full CommonMark renderer: the knowledge base stores blocks
// for retrieval and reading. Headings, paragraphs, lists, fenced code, tables
// and blockquotes cover the documentation files users import.

import { createHash } from 'node:crypto'

import { buildKnowledgeDocument, type RawBlock } from './document.ts'
import type { KnowledgeDocument } from './types.ts'

function stripInline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/(\*\*|__)(.*?)\1/gu, '$2')
    .replace(/(\*|_)(.*?)\1/gu, '$2')
    .replace(/<[^>]+>/gu, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!])/gu, '$1')
    .trim()
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/u.test(line)
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/u, '').replace(/\|$/u, '')
  return trimmed.split('|').map((cell) => stripInline(cell))
}

function hashOf(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** Parse one Markdown file. The first h1 becomes the document title. */
export function parseMarkdown(
  input: { id: string; sourceId: string; name: string; text: string },
): KnowledgeDocument {
  const normalized = input.text.replace(/^\uFEFF/u, '').replace(/\r\n?/gu, '\n')
  const lines = normalized.split('\n')
  const blocks: RawBlock[] = []
  let title = input.name.replace(/\.(md|markdown|mdx)$/iu, '')
  let titleTaken = false
  let paragraph: string[] = []
  let listItem: string[] = []
  let quote: string[] = []
  let code: { lang: string; lines: string[] } | null = null

  const flushParagraph = () => {
    if (paragraph.length === 0) return
    const text = paragraph.map(stripInline).filter(Boolean).join('\n')
    if (text) blocks.push({ kind: 'paragraph', text })
    paragraph = []
  }
  const flushList = () => {
    if (listItem.length === 0) return
    const text = listItem.map(stripInline).filter(Boolean).join('\n')
    if (text) blocks.push({ kind: 'list', text })
    listItem = []
  }
  const flushQuote = () => {
    if (quote.length === 0) return
    const text = quote.map(stripInline).filter(Boolean).join('\n')
    if (text) blocks.push({ kind: 'quote', text })
    quote = []
  }
  const flushAll = () => {
    flushParagraph()
    flushList()
    flushQuote()
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    if (code) {
      if (/^\s*(`{3,}|~{3,})\s*$/u.test(line)) {
        blocks.push({ kind: 'code', text: code.lines.join('\n'), lang: code.lang })
        code = null
      } else {
        code.lines.push(line)
      }
      continue
    }
    const fence = /^\s*(`{3,}|~{3,})(.*)$/u.exec(line)
    if (fence) {
      flushAll()
      const lang = fence[2]!.trim().split(/\s+/u)[0] ?? ''
      code = { lang, lines: [] }
      continue
    }
    if (line.trim() === '') {
      flushAll()
      continue
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/u.exec(line)
    if (heading) {
      flushAll()
      const level = heading[1]!.length
      const text = stripInline(heading[2]!)
      if (!text) continue
      if (level === 1 && !titleTaken) {
        title = text
        titleTaken = true
        continue
      }
      blocks.push({ kind: 'heading', text, level })
      continue
    }
    // Setext headings: a paragraph line followed by === or ---.
    const next = lines[index + 1]
    if (
      paragraph.length === 1
      && next !== undefined
      && /^\s*(=+|-+)\s*$/u.test(next)
      && line.trim() !== ''
    ) {
      const text = stripInline(paragraph[0]!)
      paragraph = []
      if (text) {
        const level = next.trim().startsWith('=') ? 1 : 2
        if (level === 1 && !titleTaken) {
          title = text
          titleTaken = true
        } else {
          blocks.push({ kind: 'heading', text, level })
        }
      }
      index += 1
      continue
    }
    const list = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/u.exec(line)
    if (list) {
      flushParagraph()
      flushQuote()
      listItem.push(list[1]!)
      continue
    }
    const quoted = /^\s*>\s?(.*)$/u.exec(line)
    if (quoted) {
      flushParagraph()
      flushList()
      quote.push(quoted[1]!)
      continue
    }
    if (/^\s*(?:[-*_])(?:\s*[-*_]){2,}\s*$/u.test(line)) {
      flushAll()
      continue
    }
    // GFM table: header row + separator + body rows.
    if (line.includes('|') && next !== undefined && isTableSeparator(next)) {
      flushAll()
      const rows = [splitTableRow(line)]
      const widths = rows[0]!.length
      index += 1
      while (index + 1 < lines.length) {
        const candidate = lines[index + 1]!
        if (candidate.trim() === '' || !candidate.includes('|')) break
        rows.push(splitTableRow(candidate))
        index += 1
      }
      const separator = Array.from({ length: widths }, () => '---')
      const rendered = [rows[0]!, separator, ...rows.slice(1)]
        .map((row) => `| ${row.join(' | ')} |`)
        .join('\n')
      blocks.push({ kind: 'table', text: rendered })
      continue
    }
    if (line.trim().startsWith('<') && line.trim().endsWith('>')) {
      const text = stripInline(line)
      if (text) {
        flushAll()
        blocks.push({ kind: 'paragraph', text })
      }
      continue
    }
    paragraph.push(line)
  }
  if (code) blocks.push({ kind: 'code', text: code.lines.join('\n'), lang: code.lang })
  flushAll()

  return buildKnowledgeDocument({
    id: input.id,
    sourceId: input.sourceId,
    title,
    path: input.name,
    hash: hashOf(normalized),
    blocks,
  })
}

// HTML article extraction for documentation sites.
//
// The host has no DOM, so this is a small tolerant parser: enough for
// server-rendered documentation pages (headings, paragraphs, lists, code,
// tables). Scripts, navigation and sidebars are dropped before blocks are
// collected. Every heading remembers the nearest id so citations can link to
// the exact section anchor.

import { createHash } from 'node:crypto'

import { buildKnowledgeDocument, type RawBlock } from './document.ts'
import type { KnowledgeDocument } from './types.ts'

interface HtmlNode {
  tag: string
  attrs: Record<string, string>
  children: HtmlNode[]
  text?: string
}

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta',
  'param', 'source', 'track', 'wbr',
])

const SKIP_TAGS = new Set([
  'script', 'style', 'noscript', 'template', 'svg', 'canvas', 'iframe',
  'nav', 'aside', 'header', 'footer', 'form', 'button', 'select', 'textarea',
  'dialog',
])

const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'main', 'ul', 'ol', 'dl', 'dt', 'dd',
  'blockquote', 'pre', 'table', 'figure', 'figcaption', 'details', 'summary',
])

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '—', ndash: '–', hellip: '…', copy: '©', reg: '®', trade: '™',
  laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  times: '×', divide: '÷', middot: '·', bull: '•', deg: '°',
}

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]+);/giu, (whole, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? whole
  })
}

function parseAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const match of source.matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu)) {
    const name = match[1]!.toLowerCase()
    attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '')
  }
  return attrs
}

/** Tolerant tag parser. Unknown closing tags are ignored, not fatal. */
export function parseHtml(html: string): HtmlNode {
  const root: HtmlNode = { tag: '#root', attrs: {}, children: [] }
  const stack: HtmlNode[] = [root]
  const current = (): HtmlNode => stack[stack.length - 1]!
  const tagPattern = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/?([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gu
  let cursor = 0
  for (const match of html.matchAll(tagPattern)) {
    const index = match.index ?? 0
    if (index > cursor) {
      const text = html.slice(cursor, index)
      if (text) current().children.push({ tag: '#text', attrs: {}, children: [], text: decodeEntities(text) })
    }
    cursor = index + match[0].length
    if (match[0].startsWith('<!--') || match[0].startsWith('<!')) continue
    const rawTag = match[1]
    if (!rawTag) continue
    const tag = rawTag.toLowerCase()
    const rawAttrs = match[2] ?? ''
    const closing = /^<\//u.test(match[0])
    if (closing) {
      for (let depth = stack.length - 1; depth > 0; depth -= 1) {
        if (stack[depth]!.tag === tag) {
          stack.length = depth
          break
        }
      }
      continue
    }
    const node: HtmlNode = { tag, attrs: parseAttributes(rawAttrs), children: [] }
    current().children.push(node)
    if (VOID_TAGS.has(tag) || /\/\s*>$/u.test(match[0])) continue
    // Raw-text elements: consume up to their closing tag in one step.
    if (tag === 'script' || tag === 'style' || tag === 'textarea' || tag === 'title') {
      const close = new RegExp(`</${tag}\\s*>`, 'iu')
      const rest = html.slice(cursor)
      const found = close.exec(rest)
      if (found) {
        const content = rest.slice(0, found.index)
        if (content) node.children.push({ tag: '#text', attrs: {}, children: [], text: decodeEntities(content) })
        cursor += found.index + found[0].length
      }
      continue
    }
    stack.push(node)
  }
  return root
}

function textOf(node: HtmlNode, raw = false): string {
  if (node.tag === '#text') return node.text ?? ''
  if (node.tag === 'br') return '\n'
  const parts: string[] = []
  for (const child of node.children) {
    if (child.tag === '#text') parts.push(child.text ?? '')
    else if (child.tag === 'br') parts.push('\n')
    else if (!SKIP_TAGS.has(child.tag)) {
      const value = textOf(child, raw)
      if (value) parts.push(value)
      if (BLOCK_TAGS.has(child.tag) || child.tag === 'li' || /^h[1-6]$/u.test(child.tag)) parts.push('\n')
    }
  }
  return parts.join(raw ? '' : ' ')
}

function clean(text: string): string {
  return text
    .replace(/\u00a0/gu, ' ')
    .replace(/[ \t]+/gu, ' ')
    .replace(/\s*\n\s*/gu, '\n')
    .trim()
}

function findFirst(node: HtmlNode, tags: ReadonlySet<string>): HtmlNode | null {
  if (tags.has(node.tag)) return node
  for (const child of node.children) {
    if (child.tag === '#text') continue
    const found = findFirst(child, tags)
    if (found) return found
  }
  return null
}

function findTitle(root: HtmlNode): string {
  const titleNode = findFirst(root, new Set(['title']))
  if (titleNode) {
    const title = clean(textOf(titleNode, true))
    if (title) return title.replace(/\s*[|·–-]\s*(magpie|denia).*$/iu, '').trim()
  }
  return ''
}

function codeLanguage(node: HtmlNode): string {
  const candidate = node.attrs.class ?? node.children.find((child) => child.tag === 'code')?.attrs.class ?? ''
  const match = /(?:language|lang)-([\w+#.-]+)/u.exec(candidate)
  return match?.[1] ?? ''
}

function tableText(node: HtmlNode): string {
  const rows: string[][] = []
  const visit = (current: HtmlNode): void => {
    if (current.tag === 'tr') {
      const cells = current.children
        .filter((child) => child.tag === 'th' || child.tag === 'td')
        .map((cell) => clean(textOf(cell)).replace(/\n/gu, ' '))
      if (cells.length > 0) rows.push(cells)
      return
    }
    for (const child of current.children) {
      if (child.tag !== '#text') visit(child)
    }
  }
  visit(node)
  if (rows.length === 0) return ''
  const width = Math.max(...rows.map((row) => row.length))
  return rows
    .map((row, index) => {
      const padded = [...row, ...Array.from({ length: width - row.length }, () => '')]
      if (index === 0) return `| ${padded.join(' | ')} |\n| ${padded.map(() => '---').join(' | ')} |`
      return `| ${padded.join(' | ')} |`
    })
    .join('\n')
}

function collect(root: HtmlNode): { title: string; blocks: RawBlock[] } {
  const blocks: RawBlock[] = []
  let title = ''
  const push = (block: RawBlock): void => {
    const previous = blocks[blocks.length - 1]
    if (previous && previous.kind === block.kind && previous.text === block.text) return
    blocks.push(block)
  }
  const walk = (node: HtmlNode, inheritedAnchor: string): void => {
    if (node.tag === '#text' || SKIP_TAGS.has(node.tag)) return
    const anchor = node.attrs.id || inheritedAnchor
    if (node.attrs['aria-hidden'] === 'true' || 'hidden' in node.attrs) return
    if (/^h[1-6]$/u.test(node.tag)) {
      const text = clean(textOf(node))
      if (!text) return
      const level = Number(node.tag[1])
      if (level === 1 && !title) title = text
      if (level === 1 && text === title) return
      push({ kind: 'heading', text, level, anchor })
      return
    }
    if (node.tag === 'pre') {
      const text = textOf(node, true).replace(/^\n+|\n+$/gu, '')
      if (text.trim()) push({ kind: 'code', text, lang: codeLanguage(node), anchor })
      return
    }
    if (node.tag === 'table') {
      const text = tableText(node)
      if (text) push({ kind: 'table', text, anchor })
      return
    }
    if (node.tag === 'li') {
      const text = clean(textOf(node))
      if (text) push({ kind: 'list', text, anchor })
      return
    }
    if (node.tag === 'blockquote') {
      const text = clean(textOf(node))
      if (text) push({ kind: 'quote', text, anchor })
      return
    }
    if (node.tag === 'dt' || node.tag === 'dd') {
      const text = clean(textOf(node))
      if (text) push({ kind: 'paragraph', text, anchor })
      return
    }
    if (node.tag === 'p' || node.tag === 'figcaption') {
      // Paragraphs nested in list items or tables were already emitted.
      const parent = node
      void parent
      const text = clean(textOf(node))
      if (text) push({ kind: node.tag === 'figcaption' ? 'caption' : 'paragraph', text, anchor })
      return
    }
    for (const child of node.children) walk(child, anchor)
  }
  walk(root, '')
  return { title, blocks }
}

export interface ParsedHtmlPage {
  title: string
  blocks: RawBlock[]
  text: string
  hash: string
}

/** Extract the main article from a full HTML page. */
export function extractHtmlPage(html: string): ParsedHtmlPage {
  const root = parseHtml(html)
  const main = findFirst(root, new Set(['main'])) ?? findFirst(root, new Set(['article'])) ?? root
  const extracted = collect(main)
  const fallbackTitle = findTitle(root)
  const title = extracted.title || fallbackTitle || '未命名文档'
  const text = extracted.blocks.map((block) => block.text).join('\n\n')
  return {
    title,
    blocks: extracted.blocks,
    text,
    hash: createHash('sha256').update(text).digest('hex'),
  }
}

export function htmlDocument(input: {
  id: string
  sourceId: string
  url: string
  html: string
}): KnowledgeDocument {
  const page = extractHtmlPage(input.html)
  return buildKnowledgeDocument({
    id: input.id,
    sourceId: input.sourceId,
    title: page.title,
    url: input.url,
    hash: page.hash,
    blocks: page.blocks,
  })
}

// Shared document assembly: raw parsed blocks -> sections + reading order.
//
// Search indexes chunks inside sections; reading always goes back to the
// original block order, so a hit can be expanded to the complete section or
// document without lossy reconstruction.

import type {
  KnowledgeBlock,
  KnowledgeBlockKind,
  KnowledgeDocument,
  KnowledgeSection,
} from './types.ts'

export interface RawBlock {
  kind: KnowledgeBlockKind
  text: string
  level?: number
  lang?: string
  /** Page anchor inherited from the nearest heading with an id. */
  anchor?: string
}

export interface RawDocument {
  id: string
  sourceId: string
  title: string
  url?: string
  path?: string
  hash: string
  blocks: RawBlock[]
}

function cleanText(text: string): string {
  return text.replace(/\r\n?/gu, '\n').replace(/[ \t]+\n/gu, '\n').trim()
}

/** Build sections from heading levels, keeping every block in reading order. */
export function buildKnowledgeDocument(raw: RawDocument): KnowledgeDocument {
  const blocks: KnowledgeBlock[] = []
  const sections: KnowledgeSection[] = []
  const stack: KnowledgeSection[] = []

  const startSection = (title: string, level: number, anchor: string): KnowledgeSection => {
    while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= level) stack.pop()
    const parent = stack[stack.length - 1]
    const path = parent ? `${parent.path} › ${title}` : title
    const section: KnowledgeSection = {
      id: `s${sections.length}`,
      title,
      path,
      anchor: anchor || parent?.anchor || '',
      level,
      blockIds: [],
    }
    sections.push(section)
    stack.push(section)
    return section
  }

  const root = startSection(raw.title, 0, '')
  let current = root
  let lastAnchor = ''

  for (const rawBlock of raw.blocks) {
    const text = rawBlock.kind === 'code' ? rawBlock.text.trim() : cleanText(rawBlock.text)
    if (text === '') continue
    if (rawBlock.kind === 'heading') {
      const level = Math.min(6, Math.max(1, rawBlock.level ?? 2))
      if (rawBlock.anchor) lastAnchor = rawBlock.anchor
      // The document title already names the root section. A leading h1 with
      // the same text would duplicate the heading path.
      if (level === 1 && text === raw.title && blocks.length === 0) continue
      current = startSection(text, level, rawBlock.anchor || lastAnchor)
    }
    const block: KnowledgeBlock = {
      id: blocks.length,
      sectionId: current.id,
      kind: rawBlock.kind,
      text,
      ...(rawBlock.level !== undefined ? { level: rawBlock.level } : {}),
      ...(rawBlock.lang !== undefined ? { lang: rawBlock.lang } : {}),
    }
    blocks.push(block)
    current.blockIds.push(block.id)
  }

  return {
    id: raw.id,
    sourceId: raw.sourceId,
    title: raw.title,
    ...(raw.url ? { url: raw.url } : {}),
    ...(raw.path ? { path: raw.path } : {}),
    hash: raw.hash,
    updatedAt: Date.now(),
    blocks,
    sections: sections.filter((section) => section.blockIds.length > 0 || section === root),
    charCount: blocks.reduce((sum, block) => sum + Array.from(block.text).length, 0),
  }
}

/** Render one block as readable text; code fences survive for the model. */
export function renderBlock(block: KnowledgeBlock): string {
  switch (block.kind) {
    case 'heading':
      return `${'#'.repeat(Math.min(6, Math.max(1, block.level ?? 2)))} ${block.text}`
    case 'code':
      return `\`\`\`${block.lang ?? ''}\n${block.text}\n\`\`\``
    case 'list':
      return `- ${block.text}`
    case 'quote':
      return block.text.split('\n').map((line) => `> ${line}`).join('\n')
    case 'table':
      return block.text
    default:
      return block.text
  }
}

export function renderBlocks(blocks: readonly KnowledgeBlock[]): string {
  return blocks.map(renderBlock).join('\n\n')
}

/** Source label used in tool output and citations. */
export function documentSource(document: KnowledgeDocument): string {
  return document.url ?? document.path ?? document.title
}

/** Human-readable citation for a section. */
export function sectionCitation(document: KnowledgeDocument, section: KnowledgeSection): string {
  const heading = section.path || document.title
  if (document.url) {
    const anchor = section.anchor ? `#${section.anchor}` : ''
    return `${document.title} › ${heading} (${document.url}${anchor})`
  }
  return `${document.title} › ${heading}`
}

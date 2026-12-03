// Knowledge bases: imported Markdown files and crawled documentation sites.
//
// A base owns sources. A source owns one or more documents (a single Markdown
// file is one document; a crawled site is one document per page). Documents
// keep their blocks in reading order so a retrieved section can always be read
// back in full, not just as a search snippet.

export type KnowledgeSourceKind = 'markdown' | 'web'

export type KnowledgeSourceStatus = 'importing' | 'ready' | 'partial' | 'error'

export type KnowledgeScope = 'auto' | 'page' | 'section'

export interface KnowledgeSource {
  id: string
  kind: KnowledgeSourceKind
  title: string
  /** File name for Markdown; entry URL for a site. */
  location: string
  /** Web sources remember the chosen discovery scope for retries. */
  scope?: KnowledgeScope
  status: KnowledgeSourceStatus
  error?: string
  addedAt: number
  updatedAt: number
  pagesDiscovered: number
  pagesIndexed: number
  documents: number
  chunks: number
}

export interface KnowledgeBase {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  sources: KnowledgeSource[]
}

export type KnowledgeBlockKind =
  | 'heading'
  | 'paragraph'
  | 'list'
  | 'code'
  | 'table'
  | 'quote'
  | 'caption'

export interface KnowledgeBlock {
  id: number
  sectionId: string
  kind: KnowledgeBlockKind
  text: string
  /** Heading level (1-6) for heading blocks. */
  level?: number
  /** Fence language for code blocks. */
  lang?: string
}

export interface KnowledgeSection {
  id: string
  /** Heading text of this section. */
  title: string
  /** Full heading path, e.g. `编写插件 › Agent 插件 › connect`. */
  path: string
  /** Nearest heading id on the source page; empty for Markdown. */
  anchor: string
  level: number
  blockIds: number[]
}

export interface KnowledgeDocument {
  id: string
  sourceId: string
  title: string
  /** Canonical page URL for web documents. */
  url?: string
  /** Display path for Markdown documents. */
  path?: string
  hash: string
  updatedAt: number
  blocks: KnowledgeBlock[]
  sections: KnowledgeSection[]
  charCount: number
}

export interface KnowledgeChunk {
  documentId: string
  sectionId: string
  anchor: string
  title: string
  heading: string
  /** Page URL or Markdown path, used for citations. */
  source: string
  text: string
  /** Token count used by BM25; includes title terms at extra weight. */
  length: number
}

export interface PersistedKnowledgeIndex {
  version: 1
  builtAt: number
  chunks: KnowledgeChunk[]
  df: Record<string, number>
  /** term -> [chunkIndex, termFrequency] pairs. */
  postings: Record<string, [number, number][]>
}

export interface KnowledgeHit {
  baseId: string
  baseName: string
  documentId: string
  sectionId: string
  anchor: string
  title: string
  heading: string
  snippet: string
  /** Human-readable source (URL or Markdown path). */
  source: string
  score: number
}

export interface KnowledgeDocumentSummary {
  id: string
  sourceId: string
  title: string
  url?: string
  path?: string
  charCount: number
  sections: number
  updatedAt: number
}

export interface KnowledgeReadPage {
  baseId: string
  documentId: string
  sectionId?: string
  title: string
  heading: string
  source: string
  text: string
  cursor: number
  nextCursor: number | null
  totalChars: number
  done: boolean
}

export interface KnowledgeBaseView extends KnowledgeBase {
  documentCount: number
  chunkCount: number
}

export interface KnowledgeDocumentView {
  document: KnowledgeDocument
  source: string
}

export interface KnowledgeMarkdownFile {
  name: string
  text: string
}

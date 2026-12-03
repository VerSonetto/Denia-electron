// Snapcompact renderer: serialize discarded history, lay it out as dense
// pages, and rasterize the middle pages to PNG. The pure archive views live in
// `archive.ts` so context rebuilding never imports the native canvas module.

import { createCanvas, GlobalFonts } from '@napi-rs/canvas'

import type { ChatMessage } from '../../core/wire.ts'
import type {
  SnapcompactArchive,
  SnapcompactFrame,
} from './archive.ts'

export type {
  SnapcompactArchive,
  SnapcompactFrame,
} from './archive.ts'

export interface RenderSnapcompactOptions {
  model?: string
  maxFrames?: number
  retainedPrompts?: readonly string[]
  width?: number
  height?: number
  padding?: number
  fontSize?: number
  lineHeight?: number
  /** Base64 payload ceiling for the whole archive (transport budget). */
  maxBytes?: number
}

const DEFAULT_WIDTH = 1568
const DEFAULT_HEIGHT = 1568
const DEFAULT_PADDING = 8
const DEFAULT_FONT_SIZE = 12
const DEFAULT_LINE_HEIGHT = 18
const DEFAULT_MAX_FRAMES = 80
/** One request's archive payload; leaves room for user images and text. */
const DEFAULT_MAX_ARCHIVE_BYTES = 12_000_000
const TOOL_RESULT_MAX_CHARS = 2000
const TOOL_ARG_MAX_CHARS = 500
const TOOL_CALL_MAX_CHARS = 2000
const TRUNCATE_HEAD_RATIO = 0.6

const CJK_FONT_RE = /Microsoft YaHei|Noto Sans SC|SimSun|SimHei|PingFang|Hiragino|Source Han|WenQuanYi|Droid Sans Fallback/i
const MONO_FONT_RE = /Cascadia Mono|Consolas|Menlo|Monaco|DejaVu Sans Mono|Liberation Mono/i

function hasCjk(text: string): boolean {
  return /[\u2e80-\u2fff\u3000-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/u.test(text)
}

function fontFamilyFor(text: string): string | undefined {
  const families = GlobalFonts.families.map((entry) => entry.family)
  if (hasCjk(text)) {
    const cjk = families.find((family) => CJK_FONT_RE.test(family))
    if (!cjk) return undefined
    return `"${cjk}"`
  }
  const mono = families.find((family) => MONO_FONT_RE.test(family))
  return mono ? `"${mono}", monospace` : 'monospace'
}

function expandTabs(text: string): string {
  return text.replaceAll('\t', '    ')
}

function isWideChar(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1faff)
  )
}

function truncateHeadTail(text: string, maxChars: number, headRatio = TRUNCATE_HEAD_RATIO): string {
  if (text.length <= maxChars) return text
  const head = Math.max(0, Math.round(maxChars * Math.min(Math.max(headRatio, 0), 1)))
  const tail = Math.max(0, maxChars - head)
  return `${text.slice(0, head)} […${text.length - maxChars}ch elided…] ${tail > 0 ? text.slice(-tail) : ''}`
}

function truncateToolArguments(argumentsText: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(argumentsText) as unknown
  } catch {
    return truncateHeadTail(argumentsText, TOOL_CALL_MAX_CHARS)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return truncateHeadTail(argumentsText, TOOL_CALL_MAX_CHARS)
  }
  const entries = Object.entries(parsed as Record<string, unknown>)
  const parts: string[] = []
  let used = 0
  for (const [key, value] of entries) {
    const rendered =
      typeof value === 'string'
        ? truncateHeadTail(value, TOOL_ARG_MAX_CHARS)
        : truncateHeadTail(safeJson(value), TOOL_ARG_MAX_CHARS)
    const piece = `${key}=${rendered}`
    if (used + piece.length > TOOL_CALL_MAX_CHARS) {
      parts.push('…')
      break
    }
    parts.push(piece)
    used += piece.length + 2
  }
  return parts.join(', ')
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

/** Serialize the discarded messages into the archive's compact transcript. */
export function serializeArchiveTranscript(messages: readonly ChatMessage[]): string {
  const parts: string[] = []
  for (const message of messages) {
    if (message.role === 'user') {
      const text = (message.content || '').trim()
      if (text) parts.push(`¶user:\n${expandTabs(text)}`)
      const count = message.parts
        ? message.parts.filter((part) => part.type === 'image').length
        : (message.images?.length ?? 0)
      if (count > 0) parts.push(`[${count} image${count === 1 ? '' : 's'} attached]`)
      continue
    }
    if (message.role === 'assistant') {
      if (message.reasoningContent?.trim()) {
        parts.push(`¶think:\n${expandTabs(message.reasoningContent.trim())}`)
      }
      if (message.content.trim()) parts.push(`¶ai:\n${expandTabs(message.content.trim())}`)
      for (const call of message.toolCalls ?? []) {
        parts.push(`¶call:${call.name}(${truncateToolArguments(call.arguments)})`)
      }
      continue
    }
    if (message.role === 'tool') {
      const text = truncateHeadTail(expandTabs(message.content), TOOL_RESULT_MAX_CHARS)
      if (text) parts.push(`¶out:\n<out>\n${text}\n</out>`)
    }
  }
  return parts.join('\n\n')
}

/** Wrap text into fixed-width display cells (wide glyphs occupy two). */
export function wrapArchiveText(text: string, cols: number): string[] {
  const lines: string[] = []
  for (const raw of expandTabs(text).split('\n')) {
    if (raw === '') {
      lines.push('')
      continue
    }
    let line = ''
    let width = 0
    for (const ch of raw) {
      const cells = isWideChar(ch) ? 2 : 1
      if (width + cells > cols && line !== '') {
        lines.push(line)
        line = ''
        width = 0
      }
      line += ch
      width += cells
    }
    lines.push(line)
  }
  return lines
}

function chunkLines(lines: readonly string[], rows: number): string[] {
  const pages: string[] = []
  for (let index = 0; index < lines.length; index += rows) {
    pages.push(lines.slice(index, index + rows).join('\n'))
  }
  return pages.length > 0 ? pages : ['']
}

interface Layout {
  textHead: string
  textTail: string
  pages: string[]
  truncatedChars: number
  cols: number
  rows: number
}

function planLayout(
  text: string,
  options: Pick<RenderSnapcompactOptions, 'width' | 'height' | 'padding' | 'fontSize' | 'lineHeight' | 'maxFrames'>,
): Layout {
  const width = options.width ?? DEFAULT_WIDTH
  const height = options.height ?? DEFAULT_HEIGHT
  const padding = options.padding ?? DEFAULT_PADDING
  const fontSize = options.fontSize ?? DEFAULT_FONT_SIZE
  const lineHeight = options.lineHeight ?? DEFAULT_LINE_HEIGHT
  const cols = Math.max(20, Math.floor((width - padding * 2) / (fontSize * 0.6)))
  const rows = Math.max(8, Math.floor((height - padding * 2) / lineHeight))
  const lines = wrapArchiveText(text, cols)
  const pages = chunkLines(lines, rows)
  const maxFrames = Math.max(1, options.maxFrames ?? DEFAULT_MAX_FRAMES)

  if (pages.length <= 2) {
    return { textHead: pages.join('\n'), textTail: '', pages: [], truncatedChars: 0, cols, rows }
  }

  const textHead = pages[0]!
  const textTail = pages[pages.length - 1]!
  let middle = pages.slice(1, -1)
  let truncatedChars = 0
  if (middle.length > maxFrames) {
    const dropped = middle.slice(0, middle.length - maxFrames)
    truncatedChars = dropped.reduce((sum, page) => sum + page.length, 0)
    middle = middle.slice(middle.length - maxFrames)
  }
  return { textHead, textTail, pages: middle, truncatedChars, cols, rows }
}

function renderPage(
  text: string,
  layout: Pick<Layout, 'cols' | 'rows'>,
  options: Pick<RenderSnapcompactOptions, 'width' | 'height' | 'padding' | 'fontSize' | 'lineHeight'>,
): SnapcompactFrame | null {
  const family = fontFamilyFor(text)
  if (!family) return null
  const width = options.width ?? DEFAULT_WIDTH
  const height = options.height ?? DEFAULT_HEIGHT
  const padding = options.padding ?? DEFAULT_PADDING
  const fontSize = options.fontSize ?? DEFAULT_FONT_SIZE
  const lineHeight = options.lineHeight ?? DEFAULT_LINE_HEIGHT
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = '#000000'
  ctx.textBaseline = 'top'
  ctx.font = `${fontSize}px ${family}`
  const widths = new Map<string, number>()
  const lines = text.split('\n')
  for (let row = 0; row < lines.length && row < layout.rows; row += 1) {
    const line = lines[row]!
    let x = padding
    const y = padding + row * lineHeight
    for (const ch of line) {
      const advance = widths.get(ch) ?? ctx.measureText(ch).width
      if (!widths.has(ch)) widths.set(ch, advance)
      if (x + advance > width - padding) break
      ctx.fillText(ch, x, y)
      x += advance
    }
  }
  const png = canvas.toBuffer('image/png')
  return {
    data: png.toString('base64'),
    mime: 'image/png',
    chars: text.length,
    cols: layout.cols,
    rows: lines.length,
  }
}

/**
 * Build one archive from the discarded messages. Returns null when the runtime
 * cannot render the transcript legibly (missing glyph coverage, native module
 * failure); the caller then advances to the next compaction method.
 */
export async function renderSnapcompactArchive(
  messages: readonly ChatMessage[],
  options: RenderSnapcompactOptions = {},
): Promise<SnapcompactArchive | null> {
  const text = serializeArchiveTranscript(messages)
  if (text.trim() === '') return null
  try {
    const layout = planLayout(text, options)
    const frames: SnapcompactFrame[] = []
    const maxBytes = Math.max(1, options.maxBytes ?? DEFAULT_MAX_ARCHIVE_BYTES)
    let bytes = 0
    let droppedChars = 0
    for (let index = 0; index < layout.pages.length; index += 1) {
      const page = layout.pages[index]!
      // A long archive can rasterize dozens of pages; yield between frames so
      // the host can finish a streaming response or answer a cancel.
      await new Promise<void>((resolve) => setImmediate(resolve))
      // The transport budget is a hard limit: stop before a frame that would
      // make the next request unusable, and account for the pages left out.
      if (frames.length > 0 && bytes + Math.ceil(page.length * 1.4) > maxBytes) {
        droppedChars = layout.pages.slice(index).reduce((sum, rest) => sum + rest.length, 0)
        break
      }
      const frame = renderPage(page, layout, options)
      if (!frame) return null
      bytes += frame.data.length
      frames.push(frame)
    }
    // A just-rendered frame may still exceed the byte budget; keep at least one
    // page so the archive is never empty, matching the one-frame floor.
    if (frames.length > 0 && bytes > maxBytes && frames.length > 1) {
      while (frames.length > 1 && bytes > maxBytes) {
        const removed = frames.shift()!
        bytes -= removed.data.length
        droppedChars += removed.chars
      }
    }
    return {
      version: 1,
      text,
      textHead: layout.textHead,
      textTail: layout.textTail,
      frames,
      retainedPrompts: [...(options.retainedPrompts ?? [])],
      truncatedChars: layout.truncatedChars + droppedChars,
      createdAt: Date.now(),
      ...(options.model ? { model: options.model } : {}),
    }
  } catch {
    return null
  }
}

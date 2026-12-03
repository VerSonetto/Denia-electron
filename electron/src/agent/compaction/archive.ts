// Pure archive views. Kept separate from the renderer so context rebuilding
// never imports the native canvas module.

import type { ImageData, MessagePart } from '../../core/wire.ts'
import type { ImageFamily } from '../../llm/capabilities.ts'
import { estimateImageTokens } from '../../llm/capabilities.ts'

export interface SnapcompactFrame {
  /** Base64 PNG payload (no data URL prefix). */
  data: string
  mime: string
  /** Source characters printed on this page. */
  chars: number
  cols: number
  rows: number
}

export interface SnapcompactArchive {
  version: 1
  /** Full serialized source, oldest → newest. */
  text: string
  /** Verbatim text kept at the oldest edge. */
  textHead: string
  /** Verbatim text kept at the newest edge. */
  textTail: string
  /** Imaged middle, in reading order. */
  frames: SnapcompactFrame[]
  /** User-written prompts of the summarized region, newest first. */
  retainedPrompts: string[]
  /** Characters dropped because the frame budget could not hold them. */
  truncatedChars: number
  createdAt: number
  model?: string
}

const FRAME_TOKEN_PLANNING = 1600

function roughTextTokens(text: string): number {
  let cjk = 0
  let other = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (
      (code >= 0x2e80 && code <= 0x2fff) ||
      (code >= 0x3000 && code <= 0x30ff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1
    } else {
      other += 1
    }
  }
  return cjk + Math.ceil(other / 4)
}

/** Structural validation for a payload read back from disk. */
export function isSnapcompactArchive(value: unknown): value is SnapcompactArchive {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const archive = value as Record<string, unknown>
  if (archive.version !== 1) return false
  if (typeof archive.text !== 'string') return false
  if (typeof archive.textHead !== 'string' || typeof archive.textTail !== 'string') return false
  if (typeof archive.truncatedChars !== 'number') return false
  if (!Array.isArray(archive.retainedPrompts) || !archive.retainedPrompts.every((p) => typeof p === 'string')) {
    return false
  }
  if (!Array.isArray(archive.frames)) return false
  return archive.frames.every((frame) => {
    if (typeof frame !== 'object' || frame === null) return false
    const entry = frame as Record<string, unknown>
    return (
      typeof entry.data === 'string' &&
      typeof entry.mime === 'string' &&
      typeof entry.chars === 'number'
    )
  })
}

function archiveImage(frame: SnapcompactFrame): ImageData {
  return { mime: frame.mime, data: frame.data }
}

/** Planned token cost of an archive for one reader family. */
export function archiveTokenEstimate(
  archive: SnapcompactArchive,
  family: ImageFamily = 'unknown',
): number {
  const text = [archive.textHead, archive.textTail, ...archive.retainedPrompts].join('\n')
  let total = roughTextTokens(text)
  for (const frame of archive.frames) {
    total += Math.max(FRAME_TOKEN_PLANNING, estimateImageTokens(archiveImage(frame), family))
  }
  return total
}

/** Budget-bounded text view for a reader that cannot accept images. */
export function archiveTextView(archive: SnapcompactArchive, maxChars = 24_000): string {
  const notice =
    archive.frames.length > 0
      ? `[This reader is text-only. ${archive.frames.length} archived image page${archive.frames.length === 1 ? '' : 's'} are omitted; the text edges and earlier prompts are included.]`
      : ''
  const edge = [notice, archive.retainedPrompts.join('\n\n'), archive.textHead, archive.textTail]
    .filter((part) => part.trim() !== '')
    .join('\n\n---\n\n')
  if (edge.length <= maxChars) return edge
  const head = Math.floor(maxChars * 0.6)
  const tail = maxChars - head
  return `${edge.slice(0, head)}\n\n[…archive text truncated…]\n\n${edge.slice(-tail)}`
}

/** Ordered context blocks; text-only readers never receive archive images. */
export function archiveParts(
  archive: SnapcompactArchive,
  vision: boolean,
  maxTextChars = 24_000,
): MessagePart[] {
  const prompts = archive.retainedPrompts.filter((prompt) => prompt.trim() !== '')
  if (!vision) {
    return [{ type: 'text', text: archiveTextView(archive, maxTextChars) }]
  }
  const parts: MessagePart[] = []
  if (prompts.length > 0) {
    parts.push({
      type: 'text',
      text: ['Earlier user prompts (verbatim, oldest → newest):', ...prompts].join('\n\n'),
    })
  }
  if (archive.textHead) parts.push({ type: 'text', text: archive.textHead })
  for (const frame of archive.frames) {
    parts.push({ type: 'image', image: archiveImage(frame) })
  }
  if (archive.textTail) parts.push({ type: 'text', text: archive.textTail })
  return parts
}

/** The model-facing lead-in printed before the archived history. */
export function archiveLeadText(archive: SnapcompactArchive): string {
  const frameCount = archive.frames.length
  const dropped =
    archive.truncatedChars > 0
      ? ` About ${archive.truncatedChars.toLocaleString()} characters of older middle history were dropped to fit the archive budget.`
      : ''
  return [
    'Resume the prior conversation. Earlier turns are archived under HISTORY below, oldest → newest.',
    'Read HISTORY fully, then continue the live conversation.',
    'Scopes: `¶user:` user, `¶think:` assistant reasoning, `¶ai:` assistant reply, `¶call:` tool call; `<out>…</out>` is tool output.',
    ...(frameCount > 0
      ? [
          `Some middle sections are images (${frameCount} page${frameCount === 1 ? '' : 's'}), in reading order between the text edges.`,
          'Each image is one transcript page: read left → right, top → bottom. Words may break across rows.',
        ]
      : []),
    dropped,
    'If an exact earlier detail matters and a section is unclear, re-derive it from the workspace instead of guessing.',
  ]
    .filter((line) => line !== '')
    .join('\n')
}

/** Short display summary for the compaction row. */
export function archiveShortSummary(archive: SnapcompactArchive): string {
  const frames = archive.frames.length
  const chars = archive.text.length
  return frames > 0
    ? `已归档 ${chars.toLocaleString()} 字符到 ${frames} 张图片`
    : `已归档 ${chars.toLocaleString()} 字符`
}

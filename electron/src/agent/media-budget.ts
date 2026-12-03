// Per-request media budget.
//
// Images are the only content whose size can jump by hundreds of thousands of
// tokens in a single step (a full-page screenshot), and once in history they are
// re-sent on every later request. The aggregate payload of one request is capped;
// over budget, the oldest user images are replaced by a one-line note.
//
// Compaction archive frames are never dropped here: they are the surviving
// memory of the summarized history. The archive sizer must keep them within
// the window; silently deleting one would lose evidence the summary says is
// available.

import type { ChatMessage, ImageData, MessagePart } from '../core/wire.ts'

/** Aggregate base64 payload allowed in one request (mirrors ZCode's 40 MiB). */
export const DEFAULT_REQUEST_MEDIA_BUDGET_BYTES = 40 * 1024 * 1024

export const OMITTED_MEDIA_NOTE =
  '\n[图片已省略:单次请求的图片总量超出预算。需要重看时请重新截图或重新读取该文件]'

/** Base64 payload size of one image (the string length is the encoded size). */
function imageBytes(image: ImageData): number {
  return image.data.length
}

function imagesOf(message: ChatMessage): ImageData[] {
  if (message.parts && message.parts.length > 0) {
    return message.parts.flatMap((part) => (part.type === 'image' ? [part.image] : []))
  }
  return message.images ?? []
}

export interface MediaBudgetResult {
  messages: ChatMessage[]
  omittedImages: number
  keptBytes: number
  /** Bytes owned by protected compaction archives. */
  archiveBytes: number
}

/**
 * Drop the oldest user images until the request fits the budget.
 *
 * `messages` is left untouched; a changed message is a shallow copy with its
 * user images removed and the note appended. Archive messages keep their
 * ordered parts byte-for-byte.
 */
export function applyMediaBudget(
  messages: readonly ChatMessage[],
  maxBytes: number = DEFAULT_REQUEST_MEDIA_BUDGET_BYTES,
): MediaBudgetResult {
  let archiveBytes = 0
  const candidates: Array<{ message: ChatMessage; bytes: number }> = []
  for (const message of messages) {
    const images = imagesOf(message)
    if (images.length === 0) continue
    const bytes = images.reduce((sum, image) => sum + imageBytes(image), 0)
    if (message.archive === true) archiveBytes += bytes
    else candidates.push({ message, bytes })
  }
  if (candidates.length === 0 && archiveBytes <= maxBytes) {
    return { messages: [...messages], omittedImages: 0, keptBytes: archiveBytes, archiveBytes }
  }

  const total = archiveBytes + candidates.reduce((sum, entry) => sum + entry.bytes, 0)
  if (total <= maxBytes) {
    return { messages: [...messages], omittedImages: 0, keptBytes: total, archiveBytes }
  }

  const out = [...messages]
  let kept = archiveBytes
  let omitted = 0
  // Newest first: the freshest images win the remaining budget.
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const entry = candidates[index]!
    // The freshest user images are what the model is acting on: keep them even
    // when they alone exceed the budget, and let older ones make room.
    if (index === candidates.length - 1 || kept + entry.bytes <= maxBytes) {
      kept += entry.bytes
      continue
    }
    const at = out.indexOf(entry.message)
    if (at < 0) continue
    omitted += imagesOf(entry.message).length
    const parts = entry.message.parts?.filter((part) => part.type !== 'image')
    out[at] = {
      ...entry.message,
      content: `${entry.message.content}${OMITTED_MEDIA_NOTE}`,
      images: [],
      ...(parts ? { parts } : {}),
    }
  }
  return { messages: out, omittedImages: omitted, keptBytes: kept, archiveBytes }
}

/** Ordered parts for a message; legacy `content` + `images` stays readable. */
export function messageParts(message: ChatMessage): MessagePart[] {
  if (message.parts && message.parts.length > 0) return message.parts
  const parts: MessagePart[] = []
  if (message.content) parts.push({ type: 'text', text: message.content })
  for (const image of message.images ?? []) parts.push({ type: 'image', image })
  return parts
}

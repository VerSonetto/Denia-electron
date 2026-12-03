// Classify provider stream failures that mean "the prompt was too large".
//
// A 413 alone is not proof: it can be a media-count or payload-byte rejection.
// The caller still tries compaction only for a token/context signal, and the
// retry is bounded by the turn.

import { LlmRequestError } from '../llm/types.ts'

const CONTEXT_OVERFLOW =
  /context[_\s-]?(?:length|window|limit)|maximum context|prompt is too long|too many tokens|token limit|reduce the (?:prompt|length)|input is too long|context_too_large|model_context_window_exceeded/i

/** True when a provider failure is plausibly a prompt-size overflow. */
export function isContextOverflowError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  let status: number | undefined
  let code = ''
  if (error instanceof LlmRequestError) {
    status = error.status
    code = error.code
  }
  if (status !== undefined && status >= 500) return false
  if (status === 429) return false
  const signalText = code ? `${code} ${message}` : message
  if (!CONTEXT_OVERFLOW.test(signalText)) return false
  // An explicit media/image limit is not a token overflow; compaction cannot
  // remove an image the user just attached in the current request.
  if (/image|media|attachment|payload too large/i.test(signalText) && !/token|context/i.test(signalText)) {
    return false
  }
  return true
}

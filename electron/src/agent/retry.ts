// Bounded retry policy for model requests.
//
// The adapters make exactly one HTTP attempt. Transient transport, stream and
// provider failures are retried here, at the turn/step boundary, because only
// the loop knows a retry is still safe: no tool has run yet, and the partial
// assistant output can be replaced by the next attempt.
//
// Permanent failures (credentials, invalid request, context overflow, policy
// refusal) are never retried. Rate limits and provider-suggested waits are
// honored so a busy route is not hammered.

import { errorMessage, truncateChars } from '../core/util.ts'
import { LlmRequestError } from '../llm/types.ts'

/** Default number of additional attempts after the first request. */
export const DEFAULT_MAX_LLM_RETRIES = 3
/** Exponential backoff base; the first retry waits roughly this long. */
export const DEFAULT_LLM_RETRY_BASE_MS = 800
/** Backoff ceiling for provider failures without a Retry-After hint. */
export const DEFAULT_LLM_RETRY_MAX_MS = 20_000
/** A provider hint longer than this is treated as "come back later". */
const MAX_PROVIDER_RETRY_AFTER_MS = 60_000
/** Model errors are logged into the transcript; keep the row compact. */
const MAX_RETRY_MESSAGE_CHARS = 500

const RETRYABLE_CODE =
  /rate[\s_-]?limit|too[\s_-]?many[\s_-]?requests|overload|temporar|unavailable|server[\s_-]?error|api[\s_-]?error|timeout|timed[\s_-]?out|connection|transport|network|socket|terminated|fetch failed|other side closed|premature|unexpected end|econn|etimedout|eai[\s_-]?again|epipe|stream[\s_-]?closed|stream[\s_-]?parse|malformed[\s_-]?response|empty[\s_-]?response/i

const PERMANENT_CODE =
  /auth|credential|unauthor|forbidden|permission|invalid[\s_-]?request|bad[\s_-]?request|unsupported|not[\s_-]?configured|no[\s_-]?adapter|context[\s_-]?(?:window|length|limit)|prompt[\s_-]?too[\s_-]?long|policy|safety|refus|content[\s_-]?filter|quota|billing|insufficient/i

/** True when another attempt can reasonably succeed without user action. */
export function isRetryableLlmError(error: unknown): boolean {
  if (error instanceof LlmRequestError) {
    // HTTP status is the strongest signal and beats provider code wording.
    if (error.status !== undefined && error.status > 0) {
      if (error.status === 408 || error.status === 425 || error.status === 429) return true
      if (error.status >= 500) return true
      if (error.status >= 400) return false
    }
    const signal = `${error.code} ${error.message}`
    if (PERMANENT_CODE.test(signal)) return false
    return RETRYABLE_CODE.test(signal)
  }
  const signal = errorMessage(error)
  if (PERMANENT_CODE.test(signal)) return false
  return RETRYABLE_CODE.test(signal)
}

/** The provider's Retry-After hint wins; otherwise use jittered exponential backoff. */
export function retryDelayMs(
  error: unknown,
  retryOrdinal: number,
  baseMs: number,
  maxMs: number,
): number {
  if (error instanceof LlmRequestError && error.retryAfterMs !== undefined) {
    return Math.max(0, Math.min(error.retryAfterMs, MAX_PROVIDER_RETRY_AFTER_MS))
  }
  const exponential = Math.min(maxMs, Math.max(0, baseMs) * 2 ** Math.max(0, retryOrdinal - 1))
  const jitter = 0.8 + Math.random() * 0.4
  return Math.max(0, Math.round(exponential * jitter))
}

/** Compact failure projection for the persistent `retry-attempt` event. */
export function retryFailureOf(error: unknown): { code: string; message: string } {
  const code = error instanceof LlmRequestError ? error.code : 'llm/stream'
  const [message] = truncateChars(errorMessage(error), MAX_RETRY_MESSAGE_CHARS, '…')
  return { code, message }
}

/**
 * Wait for the backoff window while staying responsive to cancellation.
 *
 * Resolves on both timeout and abort; the caller re-checks the signal and
 * closes the turn as aborted, which is cheaper than teaching every catch
 * boundary about a second rejection type.
 */
export function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(done, Math.max(0, ms))
    const onAbort = (): void => done()
    function done(): void {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve()
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

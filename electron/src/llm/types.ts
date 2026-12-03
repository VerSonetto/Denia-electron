// Shared LLM request vocabulary and errors.
//
// Adapters own their wire protocol; everything above them (agent loop, tests,
// future retry policy) only sees this shape.

import type { ChatMessage, ToolSchema } from '../core/wire.ts'
import type { ProviderConfig } from '../config.ts'

export interface GenerateRequest {
  provider: ProviderConfig
  model: string
  messages: ChatMessage[]
  system?: string
  tools: ToolSchema[]
  temperature?: number
  maxTokens?: number
  stop?: string[]
  reasoningEffort?: string
  /** Session-scoped provider cache identity (`prompt_cache_key`). */
  cacheKey?: string
  signal?: AbortSignal
}

export class LlmRequestError extends Error {
  readonly code: string
  readonly status?: number
  /** Provider `Retry-After` hint in milliseconds, when one was sent. */
  readonly retryAfterMs?: number
  /** Provider request id for diagnostics, when one was sent. */
  readonly requestId?: string

  constructor(
    message: string,
    code: string,
    status?: number,
    details: { retryAfterMs?: number; requestId?: string } = {},
  ) {
    super(message)
    this.name = 'LlmRequestError'
    this.code = code
    this.status = status
    if (details.retryAfterMs !== undefined) this.retryAfterMs = details.retryAfterMs
    if (details.requestId !== undefined) this.requestId = details.requestId
  }
}
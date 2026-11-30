import type { AskQuestion, AskResolution, SessionEnvelope } from './types'

export interface AskRequestView {
  requestId: string
  questions: AskQuestion[]
  timeoutMs: number
  startedAt: number
}

export interface AskCardData extends AskRequestView {
  resolution?: AskResolution
}

export function askFromEnvelope(event: Extract<SessionEnvelope, { type: 'ask-requested' }>): AskRequestView {
  return {
    requestId: event.request_id,
    questions: event.questions,
    timeoutMs: event.timeout_ms,
    startedAt: event.time,
  }
}

/** Pending requests stay in arrival order; history and live events use the same projection. */
export function applyPendingAsk(queue: Map<string, AskRequestView>, event: SessionEnvelope): boolean {
  if (event.type === 'ask-requested' && event.questions.length > 0) {
    queue.set(event.request_id, askFromEnvelope(event))
    return true
  }
  if (event.type === 'ask-resolved') return queue.delete(event.request_id)
  if (event.type === 'turn-end' && queue.size > 0) {
    queue.clear()
    return true
  }
  return false
}

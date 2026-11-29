// The `ask` channel: how a model question reaches a human and comes back.
//
// Mirrors the approval bridge but with a different contract: approvals answer
// "may I run this", asks answer "which of these do you want". The bridge never
// talks to the UI directly — the host parks the request, the HTTP client
// settles it, and a timeout or a cancelled turn is a first-class outcome rather
// than an error.

import type { AskAnswer, AskQuestion, AskResolution } from '../core/wire.ts'

/** Default waiting budget: 5 minutes. */
export const DEFAULT_ASK_TIMEOUT_MS = 300_000
/** Upper bound: 30 minutes. Longer means the task should be split instead. */
export const MAX_ASK_TIMEOUT_MS = 1_800_000
/** The shortest budget worth honouring; below it the user cannot read the card. */
export const MIN_ASK_TIMEOUT_MS = 5_000

/** One parked question set, as the host-side bridge sees it. */
export interface AskRequest {
  sessionId: string
  /** Unique id of this pending ask (answers pair with it). */
  requestId: string
  /** The tool call that asked; the UI attaches the card to that row. */
  callId: string
  questions: AskQuestion[]
  timeoutMs: number
}

/**
 * Host channel that surfaces a question set and resolves with the human's
 * answers. `signal` aborts when the turn is cancelled.
 */
export interface AskBridge {
  ask(request: AskRequest, signal: AbortSignal): Promise<AskResolution>
}

/** Clamp a model-supplied budget into the supported window. */
export function askTimeout(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return DEFAULT_ASK_TIMEOUT_MS
  return Math.min(MAX_ASK_TIMEOUT_MS, Math.max(MIN_ASK_TIMEOUT_MS, Math.floor(raw)))
}

/**
 * Render a resolution as the model-visible tool result.
 *
 * A timeout or a cancel is a normal ending, not a failure: the text stays
 * `isError: false` and names the next action, because a tool error would make
 * the model retry the same question. Partial answers ride along — the human may
 * have answered half the set before the deadline.
 */
export function renderAskResolution(resolution: AskResolution): {
  content: string
  isError: boolean
} {
  const lines: string[] = []
  switch (resolution.outcome) {
    case 'answered':
      lines.push('用户已回答。')
      break
    case 'timed-out':
      lines.push(
        '提问超时:用户在等待预算内未作答。请据现有信息继续(把采用的假设写进结论),不要原样重复同一问题。',
      )
      break
    case 'cancelled':
      lines.push('用户取消了本次提问:视为不要沿这条路径继续,请停下并说明当前状态与可选方案。')
      break
    case 'unavailable':
      lines.push(
        `当前会话无法向用户提问${resolution.reason ? `(${resolution.reason})` : ''}:请自行决策继续,并在结论里明确写出你采用的假设。`,
      )
      break
  }
  const answers = resolution.answers ?? []
  if (answers.length === 0) {
    lines.push('answers: []')
    return { content: lines.join('\n'), isError: false }
  }
  const rendered = answers.map((answer) => {
    const parts = [`"id":${JSON.stringify(answer.id)}`]
    if (answer.skipped) parts.push('"skipped":true')
    if (answer.selected.length > 0) {
      parts.push(`"selected":[${answer.selected.map((label) => JSON.stringify(label)).join(',')}]`)
    }
    if (answer.custom !== undefined && answer.custom !== '') {
      parts.push(`"custom":${JSON.stringify(answer.custom)}`)
    }
    return `{${parts.join(',')}}`
  })
  lines.push(`answers: [${rendered.join(',')}]`)
  return { content: lines.join('\n'), isError: false }
}

/**
 * Keep only answers that belong to a question in this set, dropping duplicates.
 *
 * The UI is not trusted to be the only writer: a stale request id, a retried
 * POST, or a hand-written client could name a question that was never asked.
 */
export function sanitizeAnswers(questions: AskQuestion[], raw: unknown): AskAnswer[] {
  if (!Array.isArray(raw)) return []
  const known = new Set(questions.map((question) => question.id))
  const seen = new Set<string>()
  const answers: AskAnswer[] = []
  for (const entry of raw) {
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const id = typeof record.id === 'string' ? record.id : ''
    if (id === '' || !known.has(id) || seen.has(id)) continue
    seen.add(id)
    const selected = Array.isArray(record.selected)
      ? record.selected.filter((label): label is string => typeof label === 'string')
      : []
    const custom = typeof record.custom === 'string' && record.custom.trim() !== ''
      ? record.custom.trim()
      : undefined
    const skipped = record.skipped === true
    answers.push({
      id,
      selected,
      ...(custom === undefined ? {} : { custom }),
      ...(skipped ? { skipped: true } : {}),
    })
  }
  return answers
}

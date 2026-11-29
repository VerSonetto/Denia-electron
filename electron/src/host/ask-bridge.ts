// The host side of the ask channel: it parks each question set until the HTTP
// client answers, the deadline passes, or the turn is cancelled — and it is the
// only place that settles those promises.
//
// Differences from the approval bridge that matter here:
//   * a deadline is a normal ending (`timed-out`), not an error, so the timer
//     must settle the promise and drop the entry;
//   * answers are validated against the questions that were actually asked, so
//     a stale request id or a hand-written client cannot inject an unknown id.

import type { AskAnswer, AskQuestion, AskResolution } from '../core/wire.ts'
import { sanitizeAnswers } from '../agent/ask.ts'
import type { AskBridge, AskRequest } from '../agent/ask.ts'

interface PendingEntry {
  sessionId: string
  questions: AskQuestion[]
  /** Partial answers already accepted for this request (kept on timeout). */
  answers: AskAnswer[]
  timer: NodeJS.Timeout
  settle(resolution: AskResolution): void
}

export class ServerAskBridge implements AskBridge {
  private readonly pending = new Map<string, PendingEntry>()

  ask(request: AskRequest, signal: AbortSignal): Promise<AskResolution> {
    if (signal.aborted) return Promise.resolve({ outcome: 'cancelled', answers: [] })
    return new Promise<AskResolution>((resolve) => {
      let done = false
      const finish = (resolution: AskResolution): void => {
        if (done) return
        done = true
        clearTimeout(entry.timer)
        this.pending.delete(request.requestId)
        signal.removeEventListener('abort', onAbort)
        resolve(resolution)
      }
      const onAbort = (): void => {
        finish({ outcome: 'cancelled', answers: entry.answers })
      }
      const entry: PendingEntry = {
        sessionId: request.sessionId,
        questions: request.questions,
        answers: [],
        timer: setTimeout(() => {
          finish({ outcome: 'timed-out', answers: entry.answers })
        }, request.timeoutMs),
        settle: finish,
      }
      // A timer must not keep the process alive on its own.
      entry.timer.unref?.()
      this.pending.set(request.requestId, entry)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  /**
   * Settle one parked question set with the human's answers. Returns false when
   * it is unknown or already settled (a duplicate POST is not an error the
   * client needs to retry).
   */
  answer(sessionId: string, requestId: string, rawAnswers: unknown): boolean {
    const entry = this.owned(sessionId, requestId)
    if (!entry) return false
    entry.settle({ outcome: 'answered', answers: sanitizeAnswers(entry.questions, rawAnswers) })
    return true
  }

  /** Settle one parked question set as cancelled (the user dismissed the card). */
  cancel(sessionId: string, requestId: string): boolean {
    const entry = this.owned(sessionId, requestId)
    if (!entry) return false
    entry.settle({ outcome: 'cancelled', answers: entry.answers })
    return true
  }

  /** A request is only answerable by the session that parked it. */
  private owned(sessionId: string, requestId: string): PendingEntry | undefined {
    const entry = this.pending.get(requestId)
    return entry && entry.sessionId === sessionId ? entry : undefined
  }

  /** Settle every request of one session (call when a turn stops). */
  cancelSession(sessionId: string): void {
    for (const entry of [...this.pending.values()]) {
      if (entry.sessionId !== sessionId) continue
      entry.settle({ outcome: 'cancelled', answers: entry.answers })
    }
  }

  pendingCount(sessionId?: string): number {
    if (sessionId === undefined) return this.pending.size
    let count = 0
    for (const entry of this.pending.values()) {
      if (entry.sessionId === sessionId) count += 1
    }
    return count
  }
}

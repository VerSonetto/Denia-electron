// Per-turn repeated-call tracker.
//
// The loop guard above looks at complete batches plus their actual results: it
// proves that no new information arrived. This tracker answers a narrower,
// earlier question the model can act on: "how many times in this user task
// have I issued the exact same call (tool name + normalized arguments)?" Its
// key ignores call ids and object key order, preserves array order, and never
// inspects result text. Pagination/parameter changes therefore create a new
// key, and status queries are excluded because waiting for a job or an agent
// is expected to repeat the same call.
//
// Guidance is tiered (3 / 5 / 8 occurrences) instead of one large prompt. A
// convergence stop is only allowed when every occurrence was proven not
// executed or used a read-only tool: a side-effecting call must never be
// stopped after it already ran, and no reminder may cause one more execution.
// The existing batch-level guard remains the authority for "same batch and
// same result" cycles; this module only adds the call-level cadence.

import {
  READ_ONLY_TOOLS,
  STATUS_QUERY_TOOLS,
  toolCallKey,
} from './loop-guard.ts'

export const REPEAT_TRACKER_CHANNEL = 'repeat-tracker'

/** Occurrence counts at which each guidance tier appears. */
export const REPEAT_TIERS = [3, 5, 8] as const

export const REPEAT_REMINDER_TIER_1 = [
  '[重复调用提醒] 同一个工具与同一组参数已经调用了 3 次。',
  '先确认这一步预期获得什么新信息；如果没有增量，改用已有证据或换一个能区分假设的检查，不要原样重试。',
].join('\n')

export const REPEAT_REMINDER_TIER_2 = [
  '[重复调用提醒] 同一个工具与同一组参数已经调用了 5 次。',
  '请改做成本最低的证伪检查、补齐关键缺失输入，或按现有证据收尾；继续重复不会产生新的结论。',
].join('\n')

export const REPEAT_REMINDER_TIER_3 = [
  '[重复调用提醒] 同一个工具与同一组参数已经调用了 8 次。',
  '停止重复调用：说明卡在哪里、已经试过什么、还需要什么信息，并如实给出当前状态。',
].join('\n')

/** Upper bound for distinct calls remembered in one turn. */
const MAX_TRACKED_CALLS = 256

export interface RepeatCallObservation {
  name: string
  /** Raw argument text exactly as the model produced it. */
  arguments: string
  /** Driver-proven that the tool body never ran (unknown tool, bad args, forbid, deny). */
  notExecuted?: boolean
  /** The call produced no result at all; it is not evidence of a repeated call. */
  missing?: boolean
}

export type RepeatDecision =
  | { kind: 'none' }
  | { kind: 'reminder'; tier: 1 | 2 | 3; toolName: string; count: number }
  | { kind: 'stop'; toolName: string; count: number }

interface TrackedCall {
  name: string
  count: number
  /** Highest guidance tier already emitted for this call. */
  tier: 0 | 1 | 2 | 3
  /** Some occurrence may have executed a side effect. */
  sideEffect: boolean
}

function tierFor(count: number): 0 | 1 | 2 | 3 {
  if (count >= REPEAT_TIERS[2]) return 3
  if (count >= REPEAT_TIERS[1]) return 2
  if (count >= REPEAT_TIERS[0]) return 1
  return 0
}

function reminderText(tier: 1 | 2 | 3): string {
  if (tier === 3) return REPEAT_REMINDER_TIER_3
  if (tier === 2) return REPEAT_REMINDER_TIER_2
  return REPEAT_REMINDER_TIER_1
}

export class RepeatTracker {
  /** Insertion order doubles as a cheap least-recently-used order. */
  private readonly calls = new Map<string, TrackedCall>()
  /** True once any tier reminder was emitted in this turn. */
  private reminded = false

  /**
   * Clear all evidence. A new turn creates a new instance; call this for a
   * real user/agent input, a permission change or an effective request-header
   * change, because those start a new business task.
   */
  reset(): void {
    this.calls.clear()
    this.reminded = false
  }

  /** Whether this turn already received call-level guidance. */
  hasReminded(): boolean {
    return this.reminded
  }

  /**
   * Observe one completed batch, in model order. At most one decision is
   * returned per step: the most advanced tier that became due. Other calls
   * that also became due stay queued for the next step, so one batch cannot
   * flood the request with several reminders.
   */
  observe(batch: readonly RepeatCallObservation[]): RepeatDecision {
    const touched = new Set<string>()
    for (const call of batch) {
      if (call.missing === true) continue
      if (STATUS_QUERY_TOOLS.has(call.name)) continue
      const key = toolCallKey(call.name, call.arguments)
      if (key === null) continue
      const sideEffect = call.notExecuted !== true && !READ_ONLY_TOOLS.has(call.name)
      const existing = this.calls.get(key)
      if (existing) {
        existing.count += 1
        existing.sideEffect ||= sideEffect
        // Refresh LRU position for the bounded map.
        this.calls.delete(key)
        this.calls.set(key, existing)
        touched.add(key)
      } else {
        this.calls.set(key, { name: call.name, count: 1, tier: 0, sideEffect })
        touched.add(key)
        this.evict()
      }
    }
    if (touched.size === 0) return { kind: 'none' }

    let best: { key: string; tracked: TrackedCall; tier: 1 | 2 | 3 } | null = null
    for (const key of touched) {
      const tracked = this.calls.get(key)
      if (!tracked) continue
      const due = tierFor(tracked.count)
      if (due === 0 || due <= tracked.tier) continue
      if (
        best === null ||
        due > best.tier ||
        (due === best.tier && tracked.count > best.tracked.count)
      ) {
        best = { key, tracked, tier: due }
      }
    }
    if (best === null) return { kind: 'none' }

    best.tracked.tier = best.tier
    // A side-effect-free call may close the turn at the convergence tier. The
    // driver checks this decision immediately after the batch settles and
    // before the next request, so no further call is executed.
    if (best.tier === 3 && !best.tracked.sideEffect) {
      return { kind: 'stop', toolName: best.tracked.name, count: best.tracked.count }
    }
    this.reminded = true
    return { kind: 'reminder', tier: best.tier, toolName: best.tracked.name, count: best.tracked.count }
  }

  /** Keep the per-turn map bounded without discarding a proven repeat. */
  private evict(): void {
    if (this.calls.size <= MAX_TRACKED_CALLS) return
    for (const [key, tracked] of this.calls) {
      if (tracked.count >= REPEAT_TIERS[0]) continue
      this.calls.delete(key)
      if (this.calls.size <= MAX_TRACKED_CALLS) return
    }
    const oldest = this.calls.keys().next()
    if (!oldest.done) this.calls.delete(oldest.value)
  }
}

/** Message for a decision, kept here so the driver never re-authors the text. */
export function repeatReminderText(tier: 1 | 2 | 3): string {
  return reminderText(tier)
}

export const REPEAT_TRACKER_LIMITS = {
  tiers: REPEAT_TIERS,
  trackedCalls: MAX_TRACKED_CALLS,
} as const

// Compaction preparation: choose the oldest boundary whose suffix still fits
// the recent-token budget, then partition the model-visible surface into the
// prefix to summarize and the tail kept verbatim.
//
// Denia keeps a compatibility floor: the newest `minimumKeepTurns` complete
// turns always stay verbatim. The token budget may retain *more* when the
// window has room, but never fewer.

import type {
  Envelope,
  ModelSelection,
} from '../../core/wire.ts'
import { estimateMessageTokens } from '../context-usage.ts'
import type { SurfaceItem } from '../history.ts'
import { deriveSurface } from '../history.ts'
import type { CompactionSettings } from './settings.ts'

export const MIN_MESSAGES = 4

export interface PrepareOptions {
  settings: CompactionSettings
  /** Model-aware archive rendering / replay decisions. */
  model?: ModelSelection
  vision?: boolean
  loadCompactionPayload?: (payloadId: string) => unknown
  /** Include an archive's recovered text in summary input. */
  forSummary?: boolean
}

export interface PreparedCompaction {
  events: readonly Envelope[]
  surface: readonly SurfaceItem[]
  prefix: SurfaceItem[]
  keep: SurfaceItem[]
  keepFromSeq: number
  replacesFrom: number
  replacesTo: number
  tokensBefore: number
  firstPass: boolean
  previousKeepFrom?: number
}

export type PrepareResult =
  | { kind: 'ready'; prepared: PreparedCompaction }
  | { kind: 'nothing'; reason: string }

/** First seq of the last N complete turns, or null when fewer turns exist. */
export function keepWindowStart(
  events: readonly Envelope[],
  keepTurns: number,
): number | null {
  if (keepTurns <= 0) return events[0]?.seq ?? null
  const starts: number[] = []
  let prelude: number | null = null
  let open = false
  for (const event of events) {
    switch (event.type) {
      case 'turn-start':
        starts.push(prelude ?? event.seq)
        prelude = null
        open = true
        break
      case 'turn-end':
        // Older fragments can retain an end and input but no start.
        if (!open && prelude !== null) starts.push(prelude)
        prelude = null
        open = false
        break
      case 'user-message':
      case 'agent-delivery':
        if (!open) prelude ??= event.seq
        break
      default:
        break
    }
  }
  return starts.length > keepTurns ? starts[starts.length - keepTurns]! : null
}

function lastCompaction(events: readonly Envelope[]): Extract<Envelope, { type: 'compaction-summary' }> | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]!
    if (event.type === 'compaction-summary') return event
  }
  return undefined
}

function costOf(item: SurfaceItem): number {
  return estimateMessageTokens(item.message)
}

/** Move a cut earlier until it does not separate a tool result from its call. */
function repairToolBoundary(surface: readonly SurfaceItem[], cut: number): number {
  let index = cut
  while (index > 0 && surface[index]?.message.role === 'tool') index -= 1
  return index
}

/**
 * Prepare one compaction. `forSummary` makes a previous image archive
 * contribute its recovered text, so iterative summaries do not lose the older
 * archive behind a short lead-in.
 */
export function prepareCompaction(
  events: readonly Envelope[],
  options: PrepareOptions,
): PrepareResult {
  if (events.length === 0) return { kind: 'nothing', reason: 'empty' }
  const previous = lastCompaction(events)
  const targetModel = options.model
  const surface = deriveSurface(events, {
    ...(options.loadCompactionPayload ? { loadCompactionPayload: options.loadCompactionPayload } : {}),
    ...(options.vision !== undefined ? { archiveImages: options.vision } : {}),
    ...(options.forSummary ? { archiveTextForSummary: true } : {}),
    ...(targetModel ? { model: targetModel } : {}),
  })
  if (surface.length === 0) return { kind: 'nothing', reason: 'empty' }

  const legacyKeep = keepWindowStart(events, Math.max(1, options.settings.minimumKeepTurns))
  if (legacyKeep === null) return { kind: 'nothing', reason: 'session-too-small' }
  const legacyIndex = surface.findIndex((item) => item.seq >= legacyKeep)
  if (legacyIndex < 0) return { kind: 'nothing', reason: 'already-covered' }

  // Walk back within the recent-token budget. An empty prefix would mean the
  // whole session fits, which is a no-op rather than a compaction; the
  // compatibility floor then decides the cut.
  let tokenCut = surface.length
  let accumulated = 0
  for (let index = surface.length - 1; index >= 0; index -= 1) {
    const cost = costOf(surface[index]!)
    if (accumulated + cost > options.settings.keepRecentTokens) break
    accumulated += cost
    tokenCut = index
  }

  let cut = legacyIndex
  if (tokenCut > 0 && tokenCut < legacyIndex) cut = tokenCut

  const previousKeepIndex = previous
    ? surface.findIndex((item) => item.seq >= previous.keep_from)
    : -1
  if (previousKeepIndex >= 0) cut = Math.max(cut, previousKeepIndex)
  cut = repairToolBoundary(surface, cut)
  if (previousKeepIndex >= 0) cut = Math.max(cut, previousKeepIndex)
  if (cut <= 0 || cut >= surface.length) {
    return { kind: 'nothing', reason: previous ? 'already-covered' : 'session-too-small' }
  }

  const prefix = surface.slice(0, cut)
  const keep = surface.slice(cut)
  if (prefix.length === 0) return { kind: 'nothing', reason: 'session-too-small' }
  if (!previous && prefix.length < MIN_MESSAGES) {
    return { kind: 'nothing', reason: 'session-too-small' }
  }
  if (previous && !prefix.some((item) => item.seq >= previous.keep_from)) {
    return { kind: 'nothing', reason: 'already-covered' }
  }

  const keepFromSeq = keep[0]!.seq
  const replacesFrom = events[0]!.seq
  if (keepFromSeq <= replacesFrom) return { kind: 'nothing', reason: 'session-too-small' }

  return {
    kind: 'ready',
    prepared: {
      events,
      surface,
      prefix,
      keep,
      keepFromSeq,
      replacesFrom,
      replacesTo: keepFromSeq - 1,
      tokensBefore: prefix.reduce((sum, item) => sum + costOf(item), 0),
      firstPass: previous === undefined,
      ...(previous ? { previousKeepFrom: previous.keep_from } : {}),
    },
  }
}

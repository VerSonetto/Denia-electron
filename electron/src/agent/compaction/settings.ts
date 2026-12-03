// Compaction policy: method order, token budgets, and one-off modes.
//
// The settings live under `console.compaction` (same namespace the existing
// threshold and microcompaction use). Unknown values are ignored instead of
// failing the session: a broken preference must not block recovery.

import type { CompactionMethodName } from '../../core/wire.ts'

export type CompactionMethod = CompactionMethodName

export const DEFAULT_COMPACTION_METHOD_ORDER: CompactionMethod[] = [
  'remote',
  'snapcompact',
  'handoff',
  'shake',
  'soft',
]

const METHODS: Record<CompactionMethod, true> = {
  remote: true,
  snapcompact: true,
  handoff: true,
  shake: true,
  soft: true,
}

export interface CompactionSettings {
  enabled: boolean
  methodOrder: CompactionMethod[]
  /** Tokens of the newest history kept verbatim when the window has room. */
  keepRecentTokens: number
  /** Always retain at least this many complete turns; Denia's compatibility floor. */
  minimumKeepTurns: number
  /** Hard ceiling on archive frames in one compaction. */
  maxFrames: number
  /** Output budget for a soft/handoff summary. 0 = derive from the window. */
  summaryMaxTokens: number
  /** Token budget for user prompts retained next to an image archive. */
  retainedPromptTokens: number
  /** Optional remote summarization endpoint. */
  remoteEndpoint?: string
  /** Credential reference for a cross-origin remote endpoint. */
  remoteApiKeyEnv?: string
  /** Model id sent to the remote endpoint when it differs from the chat model. */
  remoteModel?: string
  /** Whether a bare manual `/compact` may run provider-native compaction. */
  nativeRemoteEnabled: boolean
}

export function defaultCompactionSettings(): CompactionSettings {
  return {
    enabled: true,
    methodOrder: [...DEFAULT_COMPACTION_METHOD_ORDER],
    keepRecentTokens: 20_000,
    minimumKeepTurns: 2,
    maxFrames: 80,
    summaryMaxTokens: 0,
    retainedPromptTokens: 16_000,
    nativeRemoteEnabled: true,
  }
}

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/** Filter malformed entries, dedupe, and preserve the author's order. */
export function resolveMethodOrder(value: unknown): CompactionMethod[] {
  if (!Array.isArray(value)) return []
  const methods: CompactionMethod[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') continue
    const method = entry.trim() as CompactionMethod
    if (!Object.hasOwn(METHODS, method) || methods.includes(method)) continue
    methods.push(method)
  }
  return methods
}

/** Is this a method bare `/compact` may run without an explicit mode? */
export function runsForBareManual(method: CompactionMethod): boolean {
  // `handoff` is an explicit/background mode in the reference implementation;
  // `shake` is its own cleanup command. A bare compaction must end in a
  // summary or an archive the next turn can read.
  return method === 'remote' || method === 'snapcompact' || method === 'soft'
}

/**
 * Method chain for a bare manual pass. It keeps the configured order, drops
 * modes that need an explicit request, and always ends in `soft` so a manual
 * pass cannot silently do nothing when every preferred method is unavailable.
 */
export function manualMethodOrder(order: readonly CompactionMethod[]): CompactionMethod[] {
  const methods = order.filter(runsForBareManual)
  if (!methods.includes('soft')) methods.push('soft')
  return methods
}

/** Parse the `console.compaction` settings object. */
export function parseCompactionSettings(raw: unknown): CompactionSettings {
  const defaults = defaultCompactionSettings()
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return defaults
  }
  const value = raw as Record<string, unknown>
  const configured = resolveMethodOrder(value.methodOrder)
  return {
    enabled: boolean(value.enabled, defaults.enabled),
    methodOrder: configured.length > 0 ? configured : defaults.methodOrder,
    keepRecentTokens: positive(value.keepRecentTokens, defaults.keepRecentTokens),
    minimumKeepTurns: positive(value.minimumKeepTurns, defaults.minimumKeepTurns),
    maxFrames: Math.min(200, positive(value.maxFrames, defaults.maxFrames)),
    summaryMaxTokens: positive(value.summaryMaxTokens, defaults.summaryMaxTokens),
    retainedPromptTokens: positive(value.retainedPromptTokens, defaults.retainedPromptTokens),
    ...(typeof value.remoteEndpoint === 'string' && value.remoteEndpoint.trim()
      ? { remoteEndpoint: value.remoteEndpoint.trim() }
      : {}),
    ...(typeof value.remoteApiKeyEnv === 'string' && value.remoteApiKeyEnv.trim()
      ? { remoteApiKeyEnv: value.remoteApiKeyEnv.trim() }
      : {}),
    ...(typeof value.remoteModel === 'string' && value.remoteModel.trim()
      ? { remoteModel: value.remoteModel.trim() }
      : {}),
    nativeRemoteEnabled: boolean(value.nativeRemoteEnabled, defaults.nativeRemoteEnabled),
  }
}

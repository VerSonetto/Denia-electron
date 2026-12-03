// Versioned compaction payloads live beside the session log instead of inside
// every SSE event. A `compaction-summary` event carries only `payload_id`; the
// archive (source text, image frames) is read when the context is rebuilt.

import { randomUUID } from 'node:crypto'

import type { SessionStore } from './store.ts'

const PAYLOAD_ID = /^cmp_[a-f0-9]{16,64}$/

function payloadName(id: string): string {
  return `compaction-${id}.json`
}

/** Persist one payload and return the id referenced by the session event. */
export function saveCompactionPayload(
  store: SessionStore,
  sessionId: string,
  payload: unknown,
): string {
  const id = `cmp_${randomUUID().replace(/-/g, '').slice(0, 24)}`
  store.writeAuxiliary(sessionId, payloadName(id), JSON.stringify(payload))
  return id
}

/** Read a payload; a missing or corrupt file is treated as absent. */
export function loadCompactionPayload(
  store: SessionStore,
  sessionId: string,
  id: string | undefined,
): unknown {
  if (!id || !PAYLOAD_ID.test(id)) return undefined
  const text = store.readAuxiliary(sessionId, payloadName(id))
  if (text === null) return undefined
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}

/** Test seam: the on-disk name for a payload id. */
export function compactionPayloadName(id: string): string | null {
  return PAYLOAD_ID.test(id) ? payloadName(id) : null
}

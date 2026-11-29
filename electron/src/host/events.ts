import type { IncomingMessage, ServerResponse } from 'node:http'

import type { Envelope } from '../core/wire.ts'
import type { SessionStore } from '../session/store.ts'
import { json, queryNumber, sseHeaders, writeSse } from './http.ts'

export const HEARTBEAT_MS = 15_000
const POLL_MAX_SEC = 30
const POLL_DEFAULT_SEC = 25
const RING_LIMIT = 128

interface GlobalEventEntry {
  seq: number
  event: { type: string; [key: string]: unknown }
}

/**
 * Cross-session push ring and SSE client set. The ring makes `/api/events/poll`
 * cheap for clients that cannot keep an EventSource open; the live set serves
 * the desktop console.
 */
export class GlobalEventHub {
  private readonly clients = new Set<ServerResponse>()
  private readonly waiters = new Set<() => void>()
  private readonly ring: GlobalEventEntry[] = []
  private ringSeq = 0
  private readonly heartbeatTimer: NodeJS.Timeout
  private readonly running: () => string[]

  constructor(
    running: () => string[],
    heartbeatMs = HEARTBEAT_MS,
  ) {
    this.running = running
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) writeSse(client, { type: 'hb' })
    }, heartbeatMs)
    this.heartbeatTimer.unref?.()
  }

  broadcast(event: { type: string; [key: string]: unknown }): void {
    this.ringSeq += 1
    this.ring.push({ seq: this.ringSeq, event })
    if (this.ring.length > RING_LIMIT) this.ring.splice(0, this.ring.length - RING_LIMIT)
    for (const client of this.clients) writeSse(client, event)
    for (const wake of this.waiters) wake()
    this.waiters.clear()
  }

  handleSse(req: IncomingMessage, res: ServerResponse): void {
    res.writeHead(200, sseHeaders())
    res.write('retry: 1000\n\n')
    this.clients.add(res)
    writeSse(res, { type: 'running-snapshot', ids: this.running() })
    req.on('close', () => {
      this.clients.delete(res)
    })
  }

  async handlePoll(res: ServerResponse, url: URL): Promise<void> {
    const after = queryNumber(url, 'after') ?? 0
    const waitSec = Math.max(
      0,
      Math.min(POLL_MAX_SEC, queryNumber(url, 'wait') ?? POLL_DEFAULT_SEC),
    )
    const deadline = Date.now() + waitSec * 1000
    while (true) {
      if (res.destroyed || res.writableEnded) return
      const pending = this.ring.filter((entry) => entry.seq > after).slice(0, 64)
      if (pending.length > 0 || Date.now() >= deadline) {
        json(res, 200, {
          events: pending.map((entry) => entry.event),
          seq: pending.length > 0 ? pending[pending.length - 1]!.seq : after,
          resync: false,
          running: this.running(),
        })
        return
      }
      // Wake on the next broadcast instead of scanning the ring every 250 ms:
      // a hold must feel like push, not like a short poll.
      await new Promise<void>((resolve) => {
        const finish = (): void => {
          clearTimeout(timer)
          this.waiters.delete(finish)
          res.off('close', finish)
          resolve()
        }
        const timer = setTimeout(finish, Math.max(0, deadline - Date.now()))
        this.waiters.add(finish)
        res.once('close', finish)
      })
    }
  }

  close(): void {
    clearInterval(this.heartbeatTimer)
    for (const client of this.clients) client.end()
    this.clients.clear()
  }
}

/** Per-session follow stream: replay from the cursor, then stream live. */
export function followSse(
  store: SessionStore,
  req: IncomingMessage,
  res: ServerResponse,
  sessionId: string,
): void {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const after = queryNumber(url, 'after') ?? 0
  res.writeHead(200, sseHeaders())
  res.write('retry: 1000\n\n')
  // An immediate frame lets clients distinguish "headers arrived but the body
  // is buffered by a proxy" from a live stream, without waiting 15 seconds.
  writeSse(res, { type: 'hb' })
  let lastSent = after
  let replaying = true
  const pending: Envelope[] = []

  const send = (envelope: Envelope): void => {
    if (envelope.seq <= lastSent) return
    lastSent = envelope.seq
    writeSse(res, envelope)
  }
  const unsubscribe = store.subscribe(sessionId, (envelope) => {
    if (replaying) pending.push(envelope)
    else send(envelope)
  })
  for (const envelope of store.eventsAfter(sessionId, after)) send(envelope)
  replaying = false
  for (const envelope of pending) send(envelope)
  const heartbeat = setInterval(() => writeSse(res, { type: 'hb' }), HEARTBEAT_MS)
  heartbeat.unref?.()
  req.on('close', () => {
    clearInterval(heartbeat)
    unsubscribe()
  })
}

/** Polling fallback for the same follow stream. */
export async function followPoll(
  store: SessionStore,
  res: ServerResponse,
  sessionId: string,
  url: URL,
): Promise<void> {
  const after = queryNumber(url, 'after') ?? 0
  const waitSec = Math.max(
    0,
    Math.min(POLL_MAX_SEC, queryNumber(url, 'wait') ?? POLL_DEFAULT_SEC),
  )
  const deadline = Date.now() + waitSec * 1000
  let wake: (() => void) | null = null
  const unsubscribe = store.subscribe(sessionId, () => {
    const current = wake
    wake = null
    current?.()
  })
  try {
    while (true) {
      if (res.destroyed || res.writableEnded) return
      const envelopes = store.eventsAfter(sessionId, after)
      if (envelopes.length > 0 || Date.now() >= deadline) {
        const last = envelopes[envelopes.length - 1]
        json(res, 200, { envelopes, seq: last?.seq ?? after })
        return
      }
      // Subscribe first, then wait: a new envelope resolves this promise on
      // the store's broadcast tick, so the response leaves with one event-loop
      // hop instead of polling twice a second.
      await new Promise<void>((resolve) => {
        const finish = (): void => {
          clearTimeout(timer)
          if (wake === finish) wake = null
          res.off('close', finish)
          resolve()
        }
        const timer = setTimeout(finish, Math.max(0, deadline - Date.now()))
        wake = finish
        res.once('close', finish)
      })
    }
  } finally {
    unsubscribe()
  }
}

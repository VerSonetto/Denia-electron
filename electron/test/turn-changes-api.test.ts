// End-to-end: a write_file turn persists a net change record and the session
// API returns it. The card can read this instead of accumulating tool args.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { startHost } from '../src/host/server.ts'
import type { Envelope } from '../src/core/wire.ts'
import { startMockGateway, writeConfig } from './helpers/mock-gateway.ts'

function tempDirs(): { home: string; cwd: string; webDir: string } {
  return {
    home: fs.mkdtempSync(path.join(os.tmpdir(), 'denia-turn-api-home-')),
    cwd: fs.mkdtempSync(path.join(os.tmpdir(), 'denia-turn-api-cwd-')),
    webDir: fs.mkdtempSync(path.join(os.tmpdir(), 'denia-turn-api-web-')),
  }
}

async function waitForTurnEnd(baseUrl: string, sessionId: string): Promise<Envelope[]> {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const response = await fetch(`${baseUrl}/api/sessions/${sessionId}`)
    const snapshot = (await response.json()) as { events: Envelope[] }
    if (snapshot.events.some((event) => event.type === 'turn-end')) return snapshot.events
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('turn did not finish in time')
}

test('the session API returns the per-turn net change record', async () => {
  const dirs = tempDirs()
  let requests = 0
  const mock = await startMockGateway((request) => {
    if (!request.tools || request.tools.length === 0) return { text: '标题' }
    requests += 1
    return requests === 1
      ? { calls: [{ name: 'write_file', arguments: { path: 'notes/result.txt', content: 'one\ntwo\n' } }] }
      : { text: '完成。' }
  })
  writeConfig(dirs.home, mock.baseURL)
  const host = await startHost({ home: dirs.home, webDir: dirs.webDir, port: 0 })
  try {
    const created = await fetch(`${host.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd: dirs.cwd }),
    })
    assert.equal(created.status, 201)
    const { session } = (await created.json()) as { session: { id: string } }

    const prompted = await fetch(`${host.baseUrl}/api/sessions/${session.id}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: '创建一个结果文件', provider: 'mock', model: 'mock-1' }),
    })
    assert.equal(prompted.status, 202)
    await waitForTurnEnd(host.baseUrl, session.id)

    const response = await fetch(`${host.baseUrl}/api/sessions/${session.id}/turns/1/changes`)
    assert.equal(response.status, 200)
    const record = (await response.json()) as {
      turn: number
      status: string
      files: { path: string; kind: string; added: number }[]
      added: number
    }
    assert.equal(record.turn, 1)
    assert.equal(record.status, 'recorded')
    assert.equal(record.files.length, 1)
    assert.equal(record.files[0]!.path, 'notes/result.txt')
    assert.equal(record.files[0]!.kind, 'added')
    assert.equal(record.files[0]!.added, 2)
    assert.equal(record.added, 2)

    const missing = await fetch(`${host.baseUrl}/api/sessions/${session.id}/turns/99/changes`)
    assert.equal(missing.status, 404)
  } finally {
    await host.close()
    await mock.close()
  }
})

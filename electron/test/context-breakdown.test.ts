// The input-box context ring needs the effective model window. Providers may
// set it only on the model entry, so request-context must record it and the
// breakdown route must recover it for older logs.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { startHost } from '../src/host/server.ts'
import type { Host } from '../src/host/server.ts'
import type { Envelope } from '../src/core/wire.ts'
import { startMockGateway } from './helpers/mock-gateway.ts'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

async function waitFor<T>(fn: () => Promise<T | null>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await fn()
    if (value !== null) return value
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('condition not met in time')
}

async function createSession(host: Host, cwd: string): Promise<string> {
  const response = await fetch(`${host.baseUrl}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cwd }),
  })
  return ((await response.json()) as { session: { id: string } }).session.id
}

async function snapshot(host: Host, id: string): Promise<{ events: Envelope[] }> {
  return (await (await fetch(`${host.baseUrl}/api/sessions/${id}`)).json()) as { events: Envelope[] }
}

async function runPrompt(host: Host, id: string): Promise<void> {
  const response = await fetch(`${host.baseUrl}/api/sessions/${id}/prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'hi', provider: 'mock', model: 'mock-1' }),
  })
  assert.equal(response.status, 202)
  await waitFor(async () => {
    const current = await snapshot(host, id)
    const closed = current.events.some((event) => event.type === 'turn-end' && event.turn === 1)
    return closed && !host.driver.isRunning(id) ? true : null
  })
}

interface Breakdown {
  pressure: { contextWindow?: number; projectedTokens?: number }
}

async function breakdown(host: Host, id: string): Promise<Breakdown> {
  return (await (await fetch(`${host.baseUrl}/api/sessions/${id}/context-breakdown`)).json()) as Breakdown
}

test('a model-level context window overrides the provider default and reaches the breakdown', async () => {
  const home = tempDir('denia-context-window-home-')
  const webDir = tempDir('denia-context-window-web-')
  const cwd = tempDir('denia-context-window-cwd-')
  const mock = await startMockGateway(() => ({
    text: 'done',
    usage: { inputTokens: 1_200, outputTokens: 20 },
  }))
  // The model value must win over the provider-wide default.
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    providers: [{
      id: 'mock',
      name: 'Mock',
      baseURL: mock.baseURL,
      protocol: 'openai-completions',
      defaultContextWindow: 200_000,
      models: [{ id: 'mock-1', name: 'Mock 1', contextWindow: 500_000 }],
    }],
    default: { provider: 'mock', model: 'mock-1' },
  }))
  const host = await startHost({ home, webDir, port: 0 })
  try {
    const id = await createSession(host, cwd)
    await runPrompt(host, id)
    const events = (await snapshot(host, id)).events
    const requestContext = events.findLast((event) => event.type === 'request-context')
    assert.ok(requestContext && requestContext.type === 'request-context')
    assert.equal(requestContext.context_window, 500_000)
    const view = await breakdown(host, id)
    assert.equal(view.pressure.contextWindow, 500_000)
    assert.ok((view.pressure.projectedTokens ?? 0) > 0)
  } finally {
    await host.close()
    await mock.close()
  }
})

test('an old log without context_window recovers the window from the selection', async () => {
  const home = tempDir('denia-context-window-legacy-home-')
  const webDir = tempDir('denia-context-window-legacy-web-')
  const cwd = tempDir('denia-context-window-legacy-cwd-')
  const mock = await startMockGateway(() => ({
    text: 'done',
    usage: { inputTokens: 900, outputTokens: 10 },
  }))
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    providers: [{
      id: 'mock',
      name: 'Mock',
      baseURL: mock.baseURL,
      protocol: 'openai-completions',
      models: [{ id: 'mock-1', name: 'Mock 1', contextWindow: 400_000 }],
    }],
    default: { provider: 'mock', model: 'mock-1' },
  }))
  let host = await startHost({ home, webDir, port: 0 })
  let id = ''
  try {
    id = await createSession(host, cwd)
    await runPrompt(host, id)
  } finally {
    await host.close()
  }
  // Simulate a log written before the fix: strip the recorded window.
  const file = path.join(home, 'sessions', id, 'session.jsonl')
  const text = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, text.replace(/,"context_window":400000/g, ''), 'utf8')
  host = await startHost({ home, webDir, port: 0 })
  try {
    const view = await breakdown(host, id)
    assert.equal(view.pressure.contextWindow, 400_000)
  } finally {
    await host.close()
    await mock.close()
  }
})

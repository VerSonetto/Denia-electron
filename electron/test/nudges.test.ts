// Runtime reminders: the max-token resume budget, and the absence of cadence
// nudges during long tool sequences.
//
// A cut-off answer still needs an in-place resume; progress/todo nagging was
// removed from the runtime, so a multi-step tool turn must not add any
// injected user message of its own.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SessionDriver } from '../src/agent/loop.ts'
import type { DriverSettings } from '../src/agent/loop.ts'
import { MAX_TOKENS_NUDGE_CHANNEL } from '../src/agent/nudges.ts'
import { loadConfig } from '../src/config.ts'
import type { Envelope } from '../src/core/wire.ts'
import { SessionStore } from '../src/session/store.ts'
import { ToolRegistry } from '../src/tools/index.ts'
import { startMockGateway, writeConfig } from './helpers/mock-gateway.ts'
import type { GatewayPlan } from './helpers/mock-gateway.ts'

interface Harness {
  driver: SessionDriver
  sessionId: string
  events(): Envelope[]
  close(): Promise<void>
}

async function startHarness(
  respond: () => GatewayPlan,
  settings: Partial<DriverSettings> = {},
): Promise<Harness> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-nudges-home-'))
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-nudges-cwd-'))
  const mock = await startMockGateway(respond)
  writeConfig(home, mock.baseURL)
  const config = loadConfig(home)
  const store = new SessionStore(home)
  const session = store.create(cwd)
  const driver = new SessionDriver(
    store,
    ToolRegistry.builtin(),
    () => config,
    { maxSteps: 20, ...settings },
  )
  driver.attachServices({
    extraSchemas: () => [],
    executeExtra: async () => undefined,
  })
  return {
    driver,
    sessionId: session.id,
    events: () => store.read(session.id)?.events ?? [],
    async close() {
      driver.dispose()
      await mock.close()
    },
  }
}

async function runTurn(harness: Harness): Promise<Envelope[]> {
  await harness.driver.startTurn(harness.sessionId, '开始', {
    selection: { provider: 'mock', model: 'mock-1' },
  })
  return harness.events()
}

function nudgesOf(events: Envelope[], channel: string): Extract<Envelope, { type: 'user-message' }>[] {
  return events.filter(
    (event): event is Extract<Envelope, { type: 'user-message' }> =>
      event.type === 'user-message' && event.channel === channel,
  )
}

/** Injected user messages other than the caller's own prompt. */
function injectedMessages(events: Envelope[]): Extract<Envelope, { type: 'user-message' }>[] {
  return events.filter(
    (event): event is Extract<Envelope, { type: 'user-message' }> =>
      event.type === 'user-message' && event.injected,
  )
}

function endReason(events: Envelope[]): unknown {
  return events.filter((event) => event.type === 'turn-end').at(-1)?.reason
}

test('a long run of tool steps injects no reminder of its own', async () => {
  let requests = 0
  const harness = await startHarness(() => {
    requests += 1
    return requests <= 8
      ? { calls: [{ name: 'ls', arguments: { path: '.', offset: requests } }] }
      : { text: '完成。' }
  })
  try {
    const events = await runTurn(harness)
    assert.equal(requests, 9)
    assert.equal(
      events.filter((event) => event.type === 'tool-call').length,
      8,
      'the turn really ran many tool steps',
    )
    assert.deepEqual(injectedMessages(events), [])
    assert.deepEqual(endReason(events), { kind: 'completed' })
  } finally {
    await harness.close()
  }
})

test('a long turn that only updates todos still injects nothing', async () => {
  let requests = 0
  const harness = await startHarness(() => {
    requests += 1
    return requests <= 8
      ? {
          calls: [
            {
              name: 'todo_write',
              arguments: { todos: [{ content: `第 ${requests} 步`, status: 'in_progress' }] },
            },
          ],
        }
      : { text: '完成。' }
  })
  try {
    const events = await runTurn(harness)
    assert.equal(requests, 9)
    assert.equal(events.filter((event) => event.type === 'todo-write').length, 8)
    assert.deepEqual(injectedMessages(events), [])
    assert.deepEqual(endReason(events), { kind: 'completed' })
  } finally {
    await harness.close()
  }
})

test('model progress text between tool steps does not add reminders either', async () => {
  let requests = 0
  const harness = await startHarness(() => {
    requests += 1
    if (requests > 5) return { text: '完成。' }
    return {
      text: `第 ${requests} 步进展。`,
      calls: [{ name: 'ls', arguments: { path: '.', offset: requests } }],
    }
  })
  try {
    const events = await runTurn(harness)
    assert.equal(requests, 6)
    assert.deepEqual(injectedMessages(events), [])
    const assistant = events.filter((event) => event.type === 'assistant-message')
    assert.equal(assistant.length, 6, 'each step keeps its own visible text')
  } finally {
    await harness.close()
  }
})

test('a max-tokens cut-off resumes in place and completes', async () => {
  let requests = 0
  const harness = await startHarness(() => {
    requests += 1
    return requests === 1
      ? { text: '前半段', finish: 'length' }
      : { text: '后半段' }
  })
  try {
    const events = await runTurn(harness)
    assert.equal(requests, 2)
    assert.equal(nudgesOf(events, MAX_TOKENS_NUDGE_CHANNEL).length, 1)
    assert.deepEqual(endReason(events), { kind: 'completed' })
  } finally {
    await harness.close()
  }
})

test('repeated max-tokens stops after the resume budget', async () => {
  let requests = 0
  const harness = await startHarness(() => {
    requests += 1
    return { text: '还是没写完', finish: 'length' }
  }, { maxTokenContinues: 1 })
  try {
    const events = await runTurn(harness)
    assert.equal(requests, 2, 'one resume, then the turn closes')
    assert.equal(nudgesOf(events, MAX_TOKENS_NUDGE_CHANNEL).length, 1)
    assert.deepEqual(endReason(events), { kind: 'max-tokens' })
  } finally {
    await harness.close()
  }
})

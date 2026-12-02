// Runtime nudges: silent-turn, todo-list and max-token resume budgets.
//
// These are timing mechanisms, not static prompt rules: they must fire at the
// right step boundary, once per turn (max-token resume: a capped count) and
// leave a scripted model free to finish on the next request.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SessionDriver } from '../src/agent/loop.ts'
import type { DriverSettings } from '../src/agent/loop.ts'
import {
  MAX_TOKENS_NUDGE_CHANNEL,
  SILENT_NUDGE_CHANNEL,
  TODO_NUDGE_CHANNEL,
} from '../src/agent/nudges.ts'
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

function endReason(events: Envelope[]): unknown {
  return events.filter((event) => event.type === 'turn-end').at(-1)?.reason
}

test('a multi-step turn suggests todo_write once, not on every step', async () => {
  let requests = 0
  const harness = await startHarness(() => {
    requests += 1
    return requests <= 2
      ? { calls: [{ name: 'ls', arguments: { path: '.' } }] }
      : { text: '完成。' }
  }, { todoNudgeAfterSteps: 2, silentNudgeMs: 600_000 })
  try {
    const events = await runTurn(harness)
    assert.equal(requests, 3)
    const nudges = nudgesOf(events, TODO_NUDGE_CHANNEL)
    assert.equal(nudges.length, 1)
    assert.match(nudges[0]!.text, /todo_write/)
  } finally {
    await harness.close()
  }
})

test('a long tool step without visible text emits one silent-turn reminder', async () => {
  let requests = 0
  const harness = await startHarness(() => {
    requests += 1
    return requests === 1
      ? { calls: [{ name: 'ls', arguments: { path: '.' } }] }
      : { text: '还在检查配置。' }
  }, { silentNudgeMs: 0, todoNudgeAfterSteps: 999 })
  try {
    const events = await runTurn(harness)
    assert.equal(requests, 2)
    assert.equal(nudgesOf(events, SILENT_NUDGE_CHANNEL).length, 1)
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

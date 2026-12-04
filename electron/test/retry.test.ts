// Bounded model-request retries.
//
// The loop, not the SDK, decides whether another attempt is safe. These tests
// pin the two halves of that contract: classification (only transient failures
// are retried) and the turn lifecycle (visible retry events, no retry after a
// permanent error, cancellation during backoff, exhaustion closes the turn).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SessionDriver } from '../src/agent/loop.ts'
import type { DriverSettings } from '../src/agent/loop.ts'
import {
  isRetryableLlmError,
  retryDelayMs,
  sleepWithAbort,
} from '../src/agent/retry.ts'
import { loadConfig } from '../src/config.ts'
import type { Envelope } from '../src/core/wire.ts'
import { LlmRequestError } from '../src/llm/types.ts'
import { SessionStore } from '../src/session/store.ts'
import { ToolRegistry } from '../src/tools/index.ts'
import { startMockGateway, writeConfig } from './helpers/mock-gateway.ts'
import type { GatewayPlan } from './helpers/mock-gateway.ts'

interface Harness {
  driver: SessionDriver
  sessionId: string
  requests: () => number
  events(): Envelope[]
  close(): Promise<void>
}

async function startHarness(
  respond: (requestCount: number) => GatewayPlan,
  settings: Partial<DriverSettings> = {},
): Promise<Harness> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-retry-home-'))
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-retry-cwd-'))
  let count = 0
  const mock = await startMockGateway(() => {
    count += 1
    return respond(count)
  })
  writeConfig(home, mock.baseURL)
  const config = loadConfig(home)
  const store = new SessionStore(home)
  const session = store.create(cwd)
  const driver = new SessionDriver(
    store,
    ToolRegistry.builtin(),
    () => config,
    {
      maxSteps: 4,
      silentNudgeAfterSteps: 999,
      todoNudgeAfterSteps: 999,
      llmRetryBaseMs: 0,
      llmRetryMaxMs: 0,
      ...settings,
    },
  )
  driver.attachServices({
    extraSchemas: () => [],
    executeExtra: async () => undefined,
  })
  return {
    driver,
    sessionId: session.id,
    requests: () => count,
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

function retriesOf(events: Envelope[]): Extract<Envelope, { type: 'retry-attempt' }>[] {
  return events.filter(
    (event): event is Extract<Envelope, { type: 'retry-attempt' }> =>
      event.type === 'retry-attempt',
  )
}

function endKind(events: Envelope[]): string | undefined {
  const reason = events.filter((event) => event.type === 'turn-end').at(-1)?.reason as
    | { kind?: string }
    | undefined
  return reason?.kind
}

function assistantTexts(events: Envelope[]): string[] {
  return events
    .filter((event) => event.type === 'assistant-message')
    .flatMap((event) =>
      event.blocks.filter((block) => block.type === 'text').map((block) => block.text),
    )
}

test('retry classification keeps permanent failures permanent', () => {
  assert.equal(isRetryableLlmError(new LlmRequestError('rate limited', 'rate_limit', 429)), true)
  assert.equal(isRetryableLlmError(new LlmRequestError('overloaded', 'overloaded_error', 529)), true)
  assert.equal(isRetryableLlmError(new LlmRequestError('socket hang up', 'ECONNRESET')), true)
  assert.equal(isRetryableLlmError(new Error('terminated')), true)
  assert.equal(isRetryableLlmError(new LlmRequestError('bad key', 'invalid_request_error', 401)), false)
  assert.equal(isRetryableLlmError(new LlmRequestError('bad request', 'invalid_request_error', 400)), false)
  assert.equal(
    isRetryableLlmError(new LlmRequestError('context length exceeded', 'context_length_exceeded', 400)),
    false,
  )
  assert.equal(isRetryableLlmError(new Error('permission denied')), false)
})

test('retry delay honors Retry-After and caps exponential growth', () => {
  const hinted = new LlmRequestError('busy', 'rate_limit', 429, { retryAfterMs: 5_000 })
  assert.equal(retryDelayMs(hinted, 1, 1, 1), 5_000)
  const long = new LlmRequestError('busy', 'rate_limit', 429, { retryAfterMs: 120_000 })
  assert.equal(retryDelayMs(long, 1, 0, 20_000), 60_000)
  const backoff = retryDelayMs(new Error('server error'), 2, 800, 20_000)
  assert.ok(backoff >= 1_280 && backoff <= 1_920, `unexpected backoff ${backoff}`)
})

test('cancellation resolves the backoff wait immediately', async () => {
  const controller = new AbortController()
  const started = Date.now()
  const wait = sleepWithAbort(30_000, controller.signal)
  controller.abort()
  await wait
  assert.ok(Date.now() - started < 100)
})

test('a transient failure is retried and the turn completes', async () => {
  const harness = await startHarness(
    (attempt) =>
      attempt === 1
        ? { fail: { status: 503, retryAfter: '0', code: 'server_error' } }
        : { text: '恢复完成' },
    { maxLlmRetries: 2 },
  )
  try {
    const events = await runTurn(harness)
    assert.equal(harness.requests(), 2)
    assert.equal(endKind(events), 'completed')
    assert.deepEqual(assistantTexts(events), ['恢复完成'])
    const retries = retriesOf(events)
    assert.equal(retries.length, 1)
    assert.equal(retries[0]!.attempt, 1)
    assert.equal(retries[0]!.delay_ms, 0)
    assert.match(retries[0]!.code, /server|http-5/)
  } finally {
    await harness.close()
  }
})

test('a permanent 400 is not retried', async () => {
  const harness = await startHarness(
    () => ({
      fail: {
        status: 400,
        code: 'invalid_request_error',
        body: JSON.stringify({ error: { message: 'bad request', type: 'invalid_request_error', code: 'invalid_request_error' } }),
      },
    }),
    { maxLlmRetries: 3 },
  )
  try {
    const events = await runTurn(harness)
    assert.equal(harness.requests(), 1)
    assert.equal(retriesOf(events).length, 0)
    assert.equal(endKind(events), 'error')
  } finally {
    await harness.close()
  }
})

test('retry budget exhausts and the turn closes as an error', async () => {
  const harness = await startHarness(
    () => ({ fail: { status: 500, code: 'server_error' } }),
    { maxLlmRetries: 2 },
  )
  try {
    const events = await runTurn(harness)
    assert.equal(harness.requests(), 3)
    assert.deepEqual(
      retriesOf(events).map((event) => event.attempt),
      [1, 2],
    )
    assert.equal(endKind(events), 'error')
  } finally {
    await harness.close()
  }
})

test('cancelling during backoff closes the turn as aborted without another request', async () => {
  const harness = await startHarness(
    () => ({ fail: { status: 503, retryAfter: '30', code: 'server_error' } }),
    { maxLlmRetries: 3 },
  )
  try {
    const turn = harness.driver.startTurn(harness.sessionId, '开始', {
      selection: { provider: 'mock', model: 'mock-1' },
    })
    const deadline = Date.now() + 2_000
    while (retriesOf(harness.events()).length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    assert.equal(retriesOf(harness.events()).length, 1)
    harness.driver.cancel(harness.sessionId)
    await turn
    assert.equal(harness.requests(), 1)
    assert.equal(endKind(harness.events()), 'aborted')
  } finally {
    await harness.close()
  }
})

test('a stream that dies mid-answer is retried from scratch', async () => {
  const harness = await startHarness(
    (attempt) =>
      attempt === 1
        ? { fail: { dropAfterText: '前半段会被丢弃' } }
        : { text: '完整回答' },
    { maxLlmRetries: 2 },
  )
  try {
    const events = await runTurn(harness)
    assert.equal(harness.requests(), 2)
    assert.equal(retriesOf(events).length, 1)
    assert.equal(endKind(events), 'completed')
    assert.deepEqual(assistantTexts(events), ['完整回答'])
  } finally {
    await harness.close()
  }
})

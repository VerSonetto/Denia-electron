// Per-turn repeated-call guidance: unit behavior plus real driver integration.
//
// The tracker counts tool name + normalized arguments inside one user task.
// It must ignore call ids, object key order and status queries, keep array
// order meaningful, guide at 3/5/8 occurrences, and only hard-stop repetitions
// that provably had no side effect. The integration cases below drive a real
// SessionDriver against a loopback mock gateway (only the model boundary is
// replaced) and assert request contents, execution counts and turn reasons.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SessionDriver } from '../src/agent/loop.ts'
import type { DriverSettings } from '../src/agent/loop.ts'
import { LOOP_GUARD_CHANNEL } from '../src/agent/loop-guard.ts'
import {
  REPEAT_TRACKER_CHANNEL,
  REPEAT_REMINDER_TIER_1,
  REPEAT_REMINDER_TIER_2,
  REPEAT_REMINDER_TIER_3,
  RepeatTracker,
  type RepeatCallObservation,
} from '../src/agent/repeat-tracker.ts'
import type { AppConfig } from '../src/config.ts'
import type { Envelope } from '../src/core/wire.ts'
import { SessionStore } from '../src/session/store.ts'
import { ToolRegistry } from '../src/tools/index.ts'
import { startMockGateway } from './helpers/mock-gateway.ts'
import type { GatewayPlan, GatewayRequest } from './helpers/mock-gateway.ts'

function call(
  name = 'read_file',
  args = '{"path":"a.txt"}',
  overrides: Partial<RepeatCallObservation> = {},
): RepeatCallObservation {
  return { name, arguments: args, ...overrides }
}

function observe(tracker: RepeatTracker, count: number, item = call()) {
  return Array.from({ length: count }, () => tracker.observe([item]))
}

// ---------------------------------------------------------------------------
// Unit behavior
// ---------------------------------------------------------------------------

test('tracker: guides at 3 and 5 occurrences, then stops a read-only repeat at 8', () => {
  const tracker = new RepeatTracker()
  const decisions = observe(tracker, 8)
  assert.deepEqual(decisions.slice(0, 2), [{ kind: 'none' }, { kind: 'none' }])
  assert.deepEqual(decisions[2], { kind: 'reminder', tier: 1, toolName: 'read_file', count: 3 })
  assert.deepEqual(decisions[3], { kind: 'none' })
  assert.deepEqual(decisions[4], { kind: 'reminder', tier: 2, toolName: 'read_file', count: 5 })
  assert.deepEqual(decisions[5], { kind: 'none' })
  assert.deepEqual(decisions[6], { kind: 'none' })
  assert.deepEqual(decisions[7], { kind: 'stop', toolName: 'read_file', count: 8 })
  assert.equal(tracker.hasReminded(), true)
})

test('tracker: a side-effecting call is guided but never hard-stopped', () => {
  const tracker = new RepeatTracker()
  const write = call('write_file', '{"path":"a.txt","content":"x"}')
  const decisions = observe(tracker, 12, write)
  assert.deepEqual(decisions[2], { kind: 'reminder', tier: 1, toolName: 'write_file', count: 3 })
  assert.deepEqual(decisions[4], { kind: 'reminder', tier: 2, toolName: 'write_file', count: 5 })
  assert.deepEqual(decisions[7], { kind: 'reminder', tier: 3, toolName: 'write_file', count: 8 })
  assert.ok(decisions.every((decision) => decision.kind !== 'stop'))
})

test('tracker: proven not-executed side effects are safe to stop', () => {
  const tracker = new RepeatTracker()
  const denied = call('write_file', '{"path":"a.txt","content":"x"}', { notExecuted: true })
  const decisions = observe(tracker, 8, denied)
  assert.deepEqual(decisions[7], { kind: 'stop', toolName: 'write_file', count: 8 })
})

test('tracker: object key order is irrelevant and array order is meaningful', () => {
  const reordered = new RepeatTracker()
  const first = call('read_file', '{"a":1,"b":{"x":2,"y":[3,4]}}')
  const second = call('read_file', '{"b":{"y":[3,4],"x":2},"a":1}')
  assert.deepEqual(
    [reordered.observe([first]), reordered.observe([second]), reordered.observe([first]), reordered.observe([second])],
    [
      { kind: 'none' },
      { kind: 'none' },
      { kind: 'reminder', tier: 1, toolName: 'read_file', count: 3 },
      { kind: 'none' },
    ],
  )

  const arrays = new RepeatTracker()
  const forward = call('read_file', '{"values":[1,2]}')
  const backward = call('read_file', '{"values":[2,1]}')
  assert.deepEqual(
    [
      arrays.observe([forward]),
      arrays.observe([backward]),
      arrays.observe([forward]),
      arrays.observe([backward]),
      arrays.observe([forward]),
    ],
    [
      { kind: 'none' },
      { kind: 'none' },
      { kind: 'none' },
      { kind: 'none' },
      { kind: 'reminder', tier: 1, toolName: 'read_file', count: 3 },
    ],
  )
})

test('tracker: changed parameters, status waits and unsafe arguments do not count', () => {
  const paged = new RepeatTracker()
  for (let offset = 1; offset <= 8; offset += 1) {
    assert.deepEqual(
      paged.observe([call('read_file', JSON.stringify({ path: 'a.txt', offset }))]),
      { kind: 'none' },
    )
  }

  const waiting = new RepeatTracker()
  assert.ok(
    observe(waiting, 8, call('job_output', '{"id":"j1"}')).every((decision) => decision.kind === 'none'),
  )

  const unsafe = new RepeatTracker()
  const deep = call('read_file', '{"a":'.repeat(80) + '1' + '}'.repeat(80))
  assert.ok(observe(unsafe, 8, deep).every((decision) => decision.kind === 'none'))
})

test('tracker: reset starts a new user task, and one step emits at most one tier', () => {
  const tracker = new RepeatTracker()
  observe(tracker, 3)
  tracker.reset()
  assert.equal(tracker.hasReminded(), false)
  assert.deepEqual(observe(tracker, 2), [{ kind: 'none' }, { kind: 'none' }])
  assert.deepEqual(tracker.observe([call()]), {
    kind: 'reminder',
    tier: 1,
    toolName: 'read_file',
    count: 3,
  })

  // Two calls cross tier 1 in the same batch: the first message wins and the
  // other tier stays due for the next step instead of flooding this request.
  const shared = new RepeatTracker()
  const a = call('read_file', '{"path":"a.txt"}')
  const b = call('read_file', '{"path":"b.txt"}')
  shared.observe([a])
  shared.observe([b])
  shared.observe([a])
  shared.observe([b])
  assert.deepEqual(shared.observe([a, b]), {
    kind: 'reminder',
    tier: 1,
    toolName: 'read_file',
    count: 3,
  })
  assert.equal(shared.observe([b]).kind, 'reminder')
})

// ---------------------------------------------------------------------------
// Integration through SessionDriver
// ---------------------------------------------------------------------------

interface Harness {
  driver: SessionDriver
  store: SessionStore
  sessionId: string
  cwd: string
  mock: Awaited<ReturnType<typeof startMockGateway>>
  events(): Envelope[]
  close(): Promise<void>
}

async function startHarness(
  respond: (request: GatewayRequest) => GatewayPlan,
  settings: Partial<DriverSettings> = {},
): Promise<Harness> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-repeat-home-'))
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-repeat-cwd-'))
  const mock = await startMockGateway(respond)
  const config: AppConfig = {
    providers: [
      {
        id: 'mock',
        name: 'Mock',
        baseURL: mock.baseURL,
        protocol: 'openai-completions',
        models: [{ id: 'mock-1', name: 'Mock 1', contextWindow: 128_000 }],
      },
    ],
    default: { provider: 'mock', model: 'mock-1' },
  }
  const store = new SessionStore(home)
  const session = store.create(cwd)
  const driver = new SessionDriver(store, ToolRegistry.builtin(), () => config, {
    maxSteps: 40,
    ...settings,
  })
  driver.attachServices({ extraSchemas: () => [], executeExtra: async () => undefined })
  return {
    driver,
    store,
    sessionId: session.id,
    cwd,
    mock,
    events: () => store.read(session.id)?.events ?? [],
    async close() {
      driver.dispose()
      await mock.close()
    },
  }
}

async function runTurn(harness: Harness, prompt = '开始'): Promise<Envelope[]> {
  await harness.driver.startTurn(harness.sessionId, prompt, {
    selection: { provider: 'mock', model: 'mock-1' },
  })
  return harness.events()
}

function repeatMessages(events: Envelope[]): Extract<Envelope, { type: 'user-message' }>[] {
  return events.filter(
    (event): event is Extract<Envelope, { type: 'user-message' }> =>
      event.type === 'user-message' && event.channel === REPEAT_TRACKER_CHANNEL,
  )
}

function guardMessages(events: Envelope[]): Extract<Envelope, { type: 'user-message' }>[] {
  return events.filter(
    (event): event is Extract<Envelope, { type: 'user-message' }> =>
      event.type === 'user-message' && event.channel === LOOP_GUARD_CHANNEL,
  )
}

function endReasons(events: Envelope[]): unknown[] {
  return events
    .filter((event): event is Extract<Envelope, { type: 'turn-end' }> => event.type === 'turn-end')
    .map((event) => event.reason)
}

function toolRequests(harness: Harness): GatewayRequest[] {
  return harness.mock.requests.filter((request) => (request.tools?.length ?? 0) > 0)
}

test('integration: pagination and changed parameters never trigger a reminder', async () => {
  const harness = await startHarness((request) => {
    const step = harness.mock.requests.length
    if (step <= 8) {
      return {
        calls: [{ name: 'read_file', arguments: { path: 'lines.txt', offset: step, limit: 1 } }],
      }
    }
    return { text: '读取完成。' }
  })
  fs.writeFileSync(
    path.join(harness.cwd, 'lines.txt'),
    Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n'),
  )
  try {
    const events = await runTurn(harness, '分页查看文件')
    // Every request carries the tool schemas; the ninth one is the final text
    // answer, while only the first eight asked for a tool call.
    assert.equal(toolRequests(harness).length, 9)
    assert.equal(events.filter((event) => event.type === 'tool-call').length, 8)
    assert.equal(events.filter((event) => event.type === 'tool-result').length, 8)
    assert.deepEqual(repeatMessages(events), [])
    assert.deepEqual(endReasons(events), [{ kind: 'completed' }])
  } finally {
    await harness.close()
  }
})

test('integration: identical read calls remind at 3 and 5, then stop before a ninth request', async () => {
  let reads = 0
  let phase: 'repeat' | 'reset' = 'repeat'
  let resetReads = 0
  let cwd = ''
  const harness = await startHarness(() => {
    if (phase === 'repeat') {
      if (reads < 8) {
        reads += 1
        // Different bytes on every call: the batch guard sees new evidence,
        // so only call-level repetition can explain the stop below.
        fs.writeFileSync(
          path.join(cwd, 'state.txt'),
          Array.from({ length: reads }, (_, index) => `value ${index} ${'x'.repeat(reads * 7)}`).join('\n'),
        )
        return { calls: [{ name: 'read_file', arguments: { path: 'state.txt' } }] }
      }
      return { text: '不再重复读取。' }
    }
    resetReads += 1
    if (resetReads <= 2) {
      return { calls: [{ name: 'read_file', arguments: { path: 'state.txt' } }] }
    }
    return { text: '新回合完成。' }
  })
  cwd = harness.cwd
  try {
    const events = await runTurn(harness, '持续读取状态')
    assert.equal(reads, 8)
    assert.equal(toolRequests(harness).length, 8, 'the stop happens before another model request')
    assert.equal(events.filter((event) => event.type === 'tool-call').length, 8)
    assert.equal(events.filter((event) => event.type === 'tool-result').length, 8)
    const reminders = repeatMessages(events)
    assert.deepEqual(reminders.map((event) => event.text), [
      REPEAT_REMINDER_TIER_1,
      REPEAT_REMINDER_TIER_2,
    ])
    assert.deepEqual(guardMessages(events), [], 'changed results are not a batch-level stall')
    assert.deepEqual(endReasons(events), [{ kind: 'loop-detected', repeats: 8 }])

    // The first after-reminder request carries tier 2; the next-step requests
    // stayed free of duplicate guidance.
    assert.ok(
      toolRequests(harness)[5]!.messages.some(
        (message) => message.role === 'user' && message.content === REPEAT_REMINDER_TIER_2,
      ),
    )
    assert.ok(
      !toolRequests(harness)[3]!.messages.some(
        (message) => message.role === 'user' && message.content === REPEAT_REMINDER_TIER_2,
      ),
    )

    // A new prompt is a new task: two identical reads stay below tier 1.
    phase = 'reset'
    const second = await runTurn(harness, '继续但只核对一次')
    assert.equal(resetReads, 3)
    assert.deepEqual(endReasons(second.slice(events.length)), [{ kind: 'completed' }])
    assert.equal(repeatMessages(second).length, 2, 'no reminder leaked into the new turn')
  } finally {
    await harness.close()
  }
})

test('integration: one identical multi-call batch earns a single reminder after three cycles', async () => {
  let steps = 0
  const harness = await startHarness(() => {
    steps += 1
    if (steps <= 3) {
      return {
        calls: [
          { name: 'read_file', arguments: { path: 'a.txt' } },
          { name: 'read_file', arguments: { path: 'b.txt' } },
        ],
      }
    }
    return { text: '完成。' }
  })
  fs.writeFileSync(path.join(harness.cwd, 'a.txt'), 'a\n')
  fs.writeFileSync(path.join(harness.cwd, 'b.txt'), 'b\n')
  try {
    const events = await runTurn(harness, '同时看两个文件')
    assert.equal(toolRequests(harness).length, 4)
    assert.equal(events.filter((event) => event.type === 'tool-call').length, 6)
    assert.equal(events.filter((event) => event.type === 'tool-result').length, 6)
    assert.equal(repeatMessages(events).length, 1)
    assert.equal(repeatMessages(events)[0]!.text, REPEAT_REMINDER_TIER_1)
    assert.equal(guardMessages(events).length, 0, 'three cycles are below the batch guard threshold')
    assert.deepEqual(endReasons(events), [{ kind: 'completed' }])
  } finally {
    await harness.close()
  }
})

test('integration: a real user interjection resets the call-level count', async () => {
  let requests = 0
  let interjected = false
  const harness = await startHarness(() => {
    requests += 1
    if (requests === 6 && !interjected) {
      interjected = true
      // The user changes direction while the sixth request is in flight. The
      // next step boundary must start a new task instead of stopping at the
      // eighth identical call of the old one.
      harness.store.append(harness.sessionId, {
        type: 'user-message',
        text: '换个方向，不要再按原参数读取',
        injected: false,
      })
    }
    if (requests <= 13) {
      // Different bytes on every read keep the batch guard out of the way.
      fs.writeFileSync(
        path.join(harness.cwd, 'moving.txt'),
        Array.from({ length: requests }, (_, index) => `v${requests}-${index}`).join('\n'),
      )
      return { calls: [{ name: 'read_file', arguments: { path: 'moving.txt' } }] }
    }
    return { text: '按新要求完成。' }
  })
  try {
    const events = await runTurn(harness, '持续读取')
    assert.equal(requests, 14, 'the old count is abandoned after the interjection')
    assert.equal(events.filter((event) => event.type === 'tool-call').length, 13)
    assert.equal(repeatMessages(events).length, 4, 'two tiers before the reset and two after')
    assert.deepEqual(endReasons(events), [{ kind: 'completed' }])
  } finally {
    await harness.close()
  }
})

test('integration: a model-request retry is not counted as a repeated tool call', async () => {
  let requests = 0
  const harness = await startHarness(
    () => {
      requests += 1
      if (requests === 1) return { fail: { status: 500 } }
      if (requests <= 4) return { calls: [{ name: 'read_file', arguments: { path: 'a.txt' } }] }
      return { text: '完成。' }
    },
    { maxLlmRetries: 1, llmRetryBaseMs: 1, llmRetryMaxMs: 2 },
  )
  fs.writeFileSync(path.join(harness.cwd, 'a.txt'), 'same\n')
  try {
    const events = await runTurn(harness, '读取一次后重试')
    assert.equal(requests, 5, 'one request retry, three tool steps, one answer')
    assert.equal(events.filter((event) => event.type === 'retry-attempt').length, 1)
    assert.equal(events.filter((event) => event.type === 'tool-call').length, 3)
    assert.deepEqual(repeatMessages(events).map((event) => event.text), [REPEAT_REMINDER_TIER_1])
    assert.deepEqual(endReasons(events), [{ kind: 'completed' }])
  } finally {
    await harness.close()
  }
})

test('integration: repeated side-effecting calls never hard-stop the turn', async () => {
  let writes = 0
  const harness = await startHarness(() => {
    writes += 1
    if (writes <= 9) {
      return {
        calls: [{ name: 'write_file', arguments: { path: 'out.txt', content: 'same bytes' } }],
      }
    }
    return { text: '写入结束。' }
  })
  try {
    const events = await runTurn(harness, '反复写入')
    assert.equal(writes, 10)
    assert.equal(events.filter((event) => event.type === 'tool-call').length, 9)
    assert.equal(events.filter((event) => event.type === 'tool-result').length, 9)
    assert.equal(fs.readFileSync(path.join(harness.cwd, 'out.txt'), 'utf8'), 'same bytes')
    assert.deepEqual(repeatMessages(events).map((event) => event.text), [
      REPEAT_REMINDER_TIER_1,
      REPEAT_REMINDER_TIER_2,
      REPEAT_REMINDER_TIER_3,
    ])
    assert.deepEqual(guardMessages(events), [], 'the weaker guard message is not duplicated')
    assert.deepEqual(endReasons(events), [{ kind: 'completed' }])
  } finally {
    await harness.close()
  }
})

test('integration: permission denial is reported as an error and never executes or reports success', async () => {
  let attempts = 0
  const harness = await startHarness(() => {
    attempts += 1
    if (attempts <= 6) {
      return { calls: [{ name: 'write_file', arguments: { path: 'blocked.txt', content: 'nope' } }] }
    }
    return { text: '写入被拒绝。' }
  })
  // A read-only sandbox keeps write_file out of the schema, but a model can
  // still name it; the execution gate must refuse it without running the body.
  harness.store.append(harness.sessionId, { type: 'permission-mode', mode: 'read-only' })
  try {
    const events = await runTurn(harness, '尝试写入')
    const results = events.filter(
      (event): event is Extract<Envelope, { type: 'tool-result' }> => event.type === 'tool-result',
    )
    assert.equal(results.length, 6)
    assert.ok(results.every((result) => result.is_error))
    assert.ok(results.every((result) => /拒绝|只读/.test(result.content)))
    assert.equal(fs.existsSync(path.join(harness.cwd, 'blocked.txt')), false)
    assert.deepEqual(endReasons(events), [{ kind: 'loop-detected', repeats: 6 }])
    assert.equal(repeatMessages(events).length, 2, 'the call-level guidance still fires before the guard stop')
  } finally {
    await harness.close()
  }
})

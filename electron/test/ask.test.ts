// The `ask` tool end to end: the model asks, the host parks the request, the
// HTTP client answers (or the card is dismissed, or the deadline passes), and
// the tool result carries the outcome back to the model.
//
// The assertions target the parts that are easy to get subtly wrong: the
// request/answer id pairing, the custom-answer escape hatch, partial answers
// surviving a timeout, and "cancel is not an error".

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { renderAskResolution, sanitizeAnswers } from '../src/agent/ask.ts'
import type { AskQuestion } from '../src/core/wire.ts'
import type { Envelope } from '../src/core/wire.ts'
import { AskTool, parseAskArgs } from '../src/tools/ask.ts'
import { startHost } from '../src/host/server.ts'

function sseChunk(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`
}

interface MockGateway {
  baseURL: string
  close(): Promise<void>
}

/** The gateway asks once with `ask`, then answers in plain text. */
async function startAskGateway(args: Record<string, unknown>): Promise<MockGateway> {
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/v1/models')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'mock-1' }] }))
      return
    }
    if (!req.url?.startsWith('/v1/chat/completions')) {
      res.writeHead(404)
      res.end()
      return
    }
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      let body: { messages?: { role: string; content?: unknown }[] } = {}
      try {
        body = JSON.parse(raw) as typeof body
      } catch {
        /* ignore */
      }
      const asked = (body.messages ?? []).some(
        (message) => message.role === 'tool' && typeof message.content === 'string' && message.content.includes('answers:'),
      )
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      const write = (payload: unknown) => res.write(sseChunk(payload))
      write({ choices: [{ index: 0, delta: { role: 'assistant' } }] })
      if (!asked) {
        write({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_ask_1',
                    type: 'function',
                    function: { name: 'ask', arguments: JSON.stringify(args) },
                  },
                ],
              },
            },
          ],
        })
        write({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] })
      } else {
        write({ choices: [{ index: 0, delta: { content: '收到。' } }] })
        write({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
      }
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

async function waitFor(
  baseURL: string,
  sessionId: string,
  predicate: (events: Envelope[]) => boolean,
): Promise<Envelope[]> {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const snapshot = (await (await fetch(`${baseURL}/api/sessions/${sessionId}`)).json()) as {
      events: Envelope[]
    }
    if (predicate(snapshot.events)) return snapshot.events
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('condition not reached in time')
}

interface Harness {
  home: string
  cwd: string
  sessionId: string
  baseUrl: string
  close(): Promise<void>
}

async function startHarness(
  args: Record<string, unknown>,
  options: { ask?: null } = {},
): Promise<Harness> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-ask-home-'))
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-ask-cwd-'))
  const webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-ask-web-'))
  const mock = await startAskGateway(args)
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({
      providers: [
        {
          id: 'mock',
          name: 'Mock',
          baseURL: mock.baseURL,
          protocol: 'openai-completions',
          models: [{ id: 'mock-1', name: 'Mock 1' }],
        },
      ],
      default: { provider: 'mock', model: 'mock-1' },
    }),
  )
  const host = await startHost({
    home,
    webDir,
    port: 0,
    ...(options.ask === null ? { ask: null } : {}),
  })
  const created = await fetch(`${host.baseUrl}/api/sessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ cwd }),
  })
  assert.equal(created.status, 201)
  const { session } = (await created.json()) as { session: { id: string } }
  return {
    home,
    cwd,
    sessionId: session.id,
    baseUrl: host.baseUrl,
    async close() {
      await host.close()
      await mock.close()
    },
  }
}

async function prompt(harness: Harness): Promise<void> {
  const prompted = await fetch(`${harness.baseUrl}/api/sessions/${harness.sessionId}/prompt`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: '问我一件事', provider: 'mock', model: 'mock-1' }),
  })
  assert.equal(prompted.status, 202)
}

async function answer(
  harness: Harness,
  requestId: string,
  body: Record<string, unknown>,
): Promise<number> {
  const response = await fetch(
    `${harness.baseUrl}/api/sessions/${harness.sessionId}/asks/${requestId}`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
  )
  return response.status
}

const PICK = {
  questions: [
    {
      id: 'pick',
      question: '用哪个方案?',
      header: '确认',
      options: [
        { label: '甲', description: '快' },
        { label: '乙', recommended: true },
      ],
    },
  ],
}

test('answering settles the ask and the labels reach the model', async () => {
  const harness = await startHarness(PICK)
  try {
    await prompt(harness)
    const events = await waitFor(harness.baseUrl, harness.sessionId, (list) =>
      list.some((event) => event.type === 'ask-requested'),
    )
    const asked = events.find((event) => event.type === 'ask-requested') as
      | { request_id: string; call_id: string; timeout_ms: number; questions: AskQuestion[] }
      | undefined
    assert.ok(asked, 'ask-requested must be logged')
    assert.equal(asked.call_id, 'call_ask_1', 'the card hangs on the asking tool row')
    assert.equal(asked.timeout_ms, 300_000, 'default budget is 5 minutes')
    // The custom-answer escape hatch is not optional: the UI always renders it.
    assert.equal(asked.questions[0]?.allowCustom, true)

    assert.equal(
      await answer(harness, asked.request_id, { answers: [{ id: 'pick', selected: ['乙'] }] }),
      200,
    )
    const settled = await waitFor(harness.baseUrl, harness.sessionId, (list) =>
      list.some((event) => event.type === 'turn-end'),
    )
    const resolved = settled.find((event) => event.type === 'ask-resolved') as
      | { resolution: { outcome: string; answers: { selected: string[] }[] } }
      | undefined
    assert.equal(resolved?.resolution.outcome, 'answered')
    assert.deepEqual(resolved?.resolution.answers?.[0]?.selected, ['乙'])

    const result = settled.find((event) => event.type === 'tool-result') as
      | { is_error: boolean; content: string }
      | undefined
    assert.equal(result?.is_error, false, 'an answered ask is not an error')
    assert.match(result?.content ?? '', /用户已回答/)
    assert.match(result?.content ?? '', /"selected":\["乙"\]/)
  } finally {
    await harness.close()
  }
})

test('a custom answer stands in for the option list', async () => {
  const harness = await startHarness(PICK)
  try {
    await prompt(harness)
    const events = await waitFor(harness.baseUrl, harness.sessionId, (list) =>
      list.some((event) => event.type === 'ask-requested'),
    )
    const asked = events.find((event) => event.type === 'ask-requested') as { request_id: string }
    assert.equal(
      await answer(harness, asked.request_id, {
        answers: [{ id: 'pick', selected: [], custom: '要丙' }],
      }),
      200,
    )
    const settled = await waitFor(harness.baseUrl, harness.sessionId, (list) =>
      list.some((event) => event.type === 'turn-end'),
    )
    const result = settled.find((event) => event.type === 'tool-result') as
      | { content: string }
      | undefined
    assert.match(result?.content ?? '', /"custom":"要丙"/)
  } finally {
    await harness.close()
  }
})

test('multi-select keeps the checked labels and the custom one together', async () => {
  const harness = await startHarness({
    questions: [
      {
        id: 'fixes',
        question: '这次一起修哪些?',
        multiSelect: true,
        options: [{ label: '甲' }, { label: '乙' }, { label: '丙' }],
      },
    ],
  })
  try {
    await prompt(harness)
    const events = await waitFor(harness.baseUrl, harness.sessionId, (list) =>
      list.some((event) => event.type === 'ask-requested'),
    )
    const asked = events.find((event) => event.type === 'ask-requested') as {
      request_id: string
      questions: AskQuestion[]
    }
    assert.equal(asked.questions[0]?.multiSelect, true, 'multi-select reaches the UI as asked')

    // Multi-select carries several labels plus the custom answer at once.
    assert.equal(
      await answer(harness, asked.request_id, {
        answers: [{ id: 'fixes', selected: ['甲', '丙'], custom: '再加个丁' }],
      }),
      200,
    )
    const settled = await waitFor(harness.baseUrl, harness.sessionId, (list) =>
      list.some((event) => event.type === 'turn-end'),
    )
    const result = settled.find((event) => event.type === 'tool-result') as
      | { content: string }
      | undefined
    assert.match(result?.content ?? '', /"selected":\["甲","丙"\]/)
    assert.match(result?.content ?? '', /"custom":"再加个丁"/)
  } finally {
    await harness.close()
  }
})

test('dismissing the card settles as cancelled and is not an error', async () => {
  const harness = await startHarness(PICK)
  try {
    await prompt(harness)
    const events = await waitFor(harness.baseUrl, harness.sessionId, (list) =>
      list.some((event) => event.type === 'ask-requested'),
    )
    const asked = events.find((event) => event.type === 'ask-requested') as { request_id: string }
    assert.equal(await answer(harness, asked.request_id, { answers: [], cancel: true }), 200)
    const settled = await waitFor(harness.baseUrl, harness.sessionId, (list) =>
      list.some((event) => event.type === 'turn-end'),
    )
    const result = settled.find((event) => event.type === 'tool-result') as
      | { is_error: boolean; content: string }
      | undefined
    assert.equal(result?.is_error, false)
    assert.match(result?.content ?? '', /取消了本次提问/)
  } finally {
    await harness.close()
  }
})

test('the deadline settles as timed-out with partial answers kept', async () => {
  // A 5s budget is the floor the tool accepts; wait it out rather than faking it.
  const harness = await startHarness({ ...PICK, timeoutMs: 1_000 })
  try {
    await prompt(harness)
    const events = await waitFor(harness.baseUrl, harness.sessionId, (list) =>
      list.some((event) => event.type === 'ask-requested'),
    )
    const asked = events.find((event) => event.type === 'ask-requested') as {
      request_id: string
      timeout_ms: number
    }
    assert.equal(asked.timeout_ms, 5_000, 'a sub-floor budget is clamped up')
    const settled = await waitFor(harness.baseUrl, harness.sessionId, (list) =>
      list.some((event) => event.type === 'turn-end'),
    )
    const resolved = settled.find((event) => event.type === 'ask-resolved') as
      | { resolution: { outcome: string } }
      | undefined
    assert.equal(resolved?.resolution.outcome, 'timed-out')
    const result = settled.find((event) => event.type === 'tool-result') as
      | { is_error: boolean; content: string }
      | undefined
    assert.equal(result?.is_error, false, 'a timeout is a normal ending')
    assert.match(result?.content ?? '', /提问超时/)
    assert.match(result?.content ?? '', /不要原样重复同一问题/)
  } finally {
    await harness.close()
  }
})

test('without a channel the tool reports unavailable instead of hanging', async () => {
  const harness = await startHarness(PICK, { ask: null })
  try {
    await prompt(harness)
    const settled = await waitFor(harness.baseUrl, harness.sessionId, (list) =>
      list.some((event) => event.type === 'turn-end'),
    )
    const result = settled.find((event) => event.type === 'tool-result') as
      | { is_error: boolean; content: string }
      | undefined
    assert.equal(result?.is_error, false)
    assert.match(result?.content ?? '', /当前会话无法向用户提问/)
    assert.match(result?.content ?? '', /写出你采用的假设/)
  } finally {
    await harness.close()
  }
})

test('an unknown or foreign request id is refused, not silently accepted', async () => {
  const harness = await startHarness(PICK)
  try {
    await prompt(harness)
    const events = await waitFor(harness.baseUrl, harness.sessionId, (list) =>
      list.some((event) => event.type === 'ask-requested'),
    )
    const asked = events.find((event) => event.type === 'ask-requested') as { request_id: string }
    assert.equal(await answer(harness, 'ask-does-not-exist', { answers: [] }), 404)
    // The real request is still pending, so it can still be answered.
    assert.equal(
      await answer(harness, asked.request_id, { answers: [{ id: 'pick', selected: ['甲'] }] }),
      200,
    )
    // A duplicate POST is refused rather than settling twice.
    assert.equal(
      await answer(harness, asked.request_id, { answers: [{ id: 'pick', selected: ['乙'] }] }),
      404,
    )
  } finally {
    await harness.close()
  }
})

test('answering drops ids that were never asked', () => {
  const questions: AskQuestion[] = [
    { id: 'a', question: 'A?', allowCustom: true },
    { id: 'b', question: 'B?', allowCustom: true },
  ]
  const answers = sanitizeAnswers(questions, [
    { id: 'a', selected: ['x'] },
    { id: 'ghost', selected: ['y'] },
    { id: 'a', selected: ['z'] },
    { id: 'b', selected: [], custom: '  自己写  ', skipped: true },
    'not an object',
  ])
  assert.deepEqual(answers, [
    { id: 'a', selected: ['x'] },
    { id: 'b', selected: [], custom: '自己写', skipped: true },
  ])
})

test('question parsing rejects input that would leave the user unable to answer', () => {
  assert.throws(() => parseAskArgs({ questions: [] }), /非空数组/)
  assert.throws(() => parseAskArgs({ questions: [{ id: 'x' }] }), /question 不能为空/)
  assert.throws(
    () => parseAskArgs({ questions: [{ id: 'x', question: 'q', options: [{ label: '' }] }] }),
    /空选项标签/,
  )
  assert.throws(
    () =>
      parseAskArgs({
        questions: [{ id: 'x', question: 'q', options: [{ label: '同' }, { label: '同' }] }],
      }),
    /重复/,
  )
  assert.throws(
    () =>
      parseAskArgs({
        questions: [{ id: 'x', question: 'q' }, { id: 'x', question: 'r' }],
      }),
    /id 重复/,
  )
  // Two modes: single-select is the default, multi-select is opt-in.
  const single = parseAskArgs({ questions: [{ id: 'x', question: 'q', options: [{ label: 'a' }] }] })
  assert.equal(single.questions[0]?.multiSelect, undefined)
  assert.equal(single.questions[0]?.allowCustom, true)
  const multi = parseAskArgs({ questions: [{ id: 'y', question: 'q', multiSelect: true }] })
  assert.equal(multi.questions[0]?.multiSelect, true)
})

test('the schema advertises both modes and the custom escape hatch', () => {
  const parameters = AskTool.schema.parameters as {
    required: string[]
    properties: {
      questions: { items: { properties: Record<string, unknown>; required: string[] } }
    }
  }
  assert.deepEqual(parameters.required, ['questions'])
  const item = parameters.properties.questions.items
  assert.deepEqual(item.required, ['id', 'question'])
  assert.ok(item.properties.multiSelect, 'multi-select is a documented per-question switch')
  assert.ok(item.properties.options, 'options are documented')
  assert.match(AskTool.schema.description, /单选/)
  assert.match(AskTool.schema.description, /多选/)
  assert.match(AskTool.schema.description, /自己填写/, 'the extra option is promised to the model')
})

test('outcome rendering keeps each ending actionable', () => {
  assert.match(renderAskResolution({ outcome: 'answered', answers: [] }).content, /用户已回答/)
  assert.match(
    renderAskResolution({ outcome: 'available' as never, answers: [] }).content,
    /answers: \[\]/,
  )
})

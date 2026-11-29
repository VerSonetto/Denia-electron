import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'

import { SessionDriver } from '../src/agent/loop.ts'
import { estimateTextTokens } from '../src/agent/context-usage.ts'
import { budgetStepOutputs, type OutputStore } from '../src/agent/tool-output.ts'
import type { ToolOutput } from '../src/core/wire.ts'
import type { AppConfig } from '../src/config.ts'
import { SessionStore } from '../src/session/store.ts'
import { ToolRegistry } from '../src/tools/index.ts'
import { lastToolContents, startMockGateway, type GatewayRequest, type GatewayPlan } from './helpers/mock-gateway.ts'

async function harness(t: TestContext, respond: (r: GatewayRequest) => GatewayPlan) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-step-evidence-'))
  const store = new SessionStore(path.join(root, 'home'))
  const session = store.create(root)
  const mock = await startMockGateway(respond)
  const config: AppConfig = {
    providers: [{ id: 'mock', name: 'Mock', baseURL: mock.baseURL, protocol: 'openai-completions', models: [{ id: 'one', contextWindow: 128_000 }] }],
    default: { provider: 'mock', model: 'one' },
  }
  const driver = new SessionDriver(store, ToolRegistry.builtin(), () => config, { maxSteps: 4 })
  t.after(async () => { driver.dispose(); await mock.close(); fs.rmSync(root, { recursive: true, force: true }) })
  return { root, store, session, mock, driver }
}

// Captured wire requests, not provider-supplied synthetic token usage.
test('a multi-file evidence batch fits one shared budget without hiding a failure or repeating work', async (t) => {
  const files = Array.from({ length: 8 }, (_, i) => `part-${i}.txt`)
  let step = 0
  const { root, store, session, mock, driver } = await harness(t, (request) => {
    if (++step === 1) return { calls: [
      ...files.map((file, i) => ({ id: `view-${i}`, name: 'read_file', arguments: { path: file } })),
      { id: 'absent', name: 'read_file', arguments: { path: 'missing.txt' } },
    ] }
    if (step === 2 && lastToolContents(request).some((text) => text.includes('output_id="view-0"'))) {
      return { calls: [{ id: 'page', name: 'read_tool_output', arguments: { output_id: 'view-0', offset: 202, limit: 1 } }] }
    }
    return { text: 'done' }
  })
  const bodies = files.map((file, i) => {
    const lines = Array.from({ length: 300 }, (_, line) => `entry-${line} ${'x'.repeat(50)}`)
    lines[200] = `MIDDLE-EVIDENCE-${i}`
    fs.writeFileSync(path.join(root, file), lines.join('\n'), 'utf8')
    return `${file} 第 1-300 行（300 行）:\n${lines.join('\n')}`
  })
  await driver.startTurn(session.id, 'Read the independent parts and recover the middle evidence.', {
    selection: { provider: 'mock', model: 'one', reasoningEffort: 'high' },
  })
  const followup = mock.requests[1]!
  const wire = followup.messages.filter((m) => m.role === 'tool')
  assert.deepEqual(wire.map((m) => m.tool_call_id), [...files.map((_, i) => `view-${i}`), 'absent'])
  const texts = lastToolContents(followup)
  const chars = (s: string) => [...s].length
  const after = texts.reduce((sum, s) => sum + chars(s), 0)
  assert.ok(after <= 32_000, `batch sent ${after} characters across ${wire.length} results`)
  assert.match(texts.at(-1)!, /读取 missing.txt 失败/)
  for (const [i, body] of bodies.entries()) {
    assert.match(texts[i]!, new RegExp(`output_id="view-${i}"`))
    assert.equal(store.readAuxiliary(session.id, `tool-output-view-${i}.txt`), body)
  }
  assert.equal(mock.requests.length, 3, 'one evidence step, one targeted page, one answer; no planner or retry')
  assert.match(lastToolContents(mock.requests[2]!).at(-1)!, /MIDDLE-EVIDENCE-0/)
  for (const request of mock.requests) {
    assert.equal((request as unknown as Record<string, unknown>).reasoning_effort, 'high')
    assert.equal(request.prompt_cache_key, session.id)
    assert.deepEqual(request.tools, mock.requests[0]!.tools)
  }
  assert.deepEqual(driver.selectionOf(session.id), { provider: 'mock', model: 'one', reasoningEffort: 'high' })
  const before = [...bodies, texts.at(-1)!]
  t.diagnostic(`tool bodies in the first follow-up: ${before.reduce((n, s) => n + chars(s), 0)} -> ${after} characters; ${before.reduce((n, s) => n + estimateTextTokens(s), 0)} -> ${texts.reduce((n, s) => n + estimateTextTokens(s), 0)} estimated tokens`)
})

test('a direct answer is one main-model request with the chosen effort and no extra workflow', async (t) => {
  const { driver, session, store, mock } = await harness(t, () => ({ text: '4' }))
  await driver.startTurn(session.id, '2 + 2?', { selection: { provider: 'mock', model: 'one', reasoningEffort: 'low' } })
  assert.equal(mock.requests.length, 1)
  assert.equal((mock.requests[0] as GatewayRequest & { reasoning_effort?: string }).reasoning_effort, 'low')
  const events = store.read(session.id)!.events
  assert.ok(!events.some((e) => e.type === 'tool-call' || e.type === 'compaction-summary'))
  assert.ok(events.some((e) => e.type === 'assistant-message' && e.blocks.some((b) => b.type === 'text' && b.text === '4')))
})

function shape(names: string[], outputs: ToolOutput[], canPage = true, storeWorks = true) {
  const saved: string[] = []
  const store: OutputStore = { save(_sid, id, text) { if (!storeWorks) return null; saved.push(text); return id }, read() { return null } }
  const preview = budgetStepOutputs(names.map((name, i) => ({ name, id: `c${i}`, arguments: '{}' })), outputs,
    { store, sessionId: 'fixture', contextWindow: 16_384, canPage })
  return { preview, saved }
}

test('short observations stay verbatim; small windows share space fairly without trimming command tails', () => {
  const body: ToolOutput = { content: '📚'.repeat(6500), isError: false }
  const cmd: ToolOutput = { content: `退出码: 0\n${'x'.repeat(6500)}\nLAST-SENTINEL`, isError: false, meta: { exit_code: 0 } }
  const tiny: ToolOutput = { content: 'no match', isError: false }
  const { preview, saved } = shape(['grep', 'ls', 'bash'], [body, tiny, cmd])
  assert.equal(preview[1], tiny)
  assert.deepEqual(saved, [body.content, cmd.content])
  assert.ok(preview.reduce((n, x) => n + [...x.content].length, 0) <= 4096)
  for (const row of [preview[0]!, preview[2]!]) assert.ok([...row.content].length >= 1900)
  assert.equal(Buffer.from(preview[0]!.content).toString(), preview[0]!.content)
  assert.match(preview[2]!.content, /^退出码: 0[\s\S]*LAST-SENTINEL/)
})

test('diagnostics, pending work, human decisions and explicit pages are not bulk reads', () => {
  const body = 'x'.repeat(5000)
  const protectedOutputs = [
    { content: body, isError: false, meta: { exit_code: 2 } },
    { content: body, isError: false, meta: { evidence_complete: false } },
    { content: body, isError: true }, { content: body, isError: false }, { content: body, isError: false },
  ]
  const { preview } = shape(['bash', 'bash', 'grep', 'ask', 'read_tool_output', 'ls'],
    [...protectedOutputs, { content: body, isError: false }])
  for (const [i, output] of protectedOutputs.entries()) assert.equal(preview[i], output)
  assert.match(preview.at(-1)!.content, /output_id="c5"/)
})

test('without artifact recovery the batch falls back to per-tool limits', () => {
  const bulk = { content: 'y'.repeat(6000), isError: false }
  assert.equal(shape(['read_file'], [bulk], false).preview[0], bulk)
  assert.equal(shape(['read_file'], [bulk], true, false).preview[0], bulk)
  const huge = { content: 'z'.repeat(35_000), isError: false }
  const noPager = shape(['read_file'], [huge], false).preview[0]!
  assert.doesNotMatch(noPager.content, /read_tool_output/)
  assert.match(noPager.content, /当前工具集不支持/)
  const noStore = shape(['read_file'], [huge], true, false).preview[0]!
  assert.ok([...noStore.content].length <= 32_000)
  assert.doesNotMatch(noStore.content, /output_id=/)
})

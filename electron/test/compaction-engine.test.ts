// End-to-end compaction selection: a vision model archives locally, a
// text-only model summarizes, an explicit no-LLM mode never silently falls
// back, and a configured remote endpoint receives the transcript.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'

import { compactSession, type CompactOptions } from '../src/agent/compact.ts'
import { isSnapcompactArchive } from '../src/agent/compaction/archive.ts'
import { deriveSurface } from '../src/agent/history.ts'
import type { AppConfig, ProviderModelConfig } from '../src/config.ts'
import type { SessionEvent } from '../src/core/wire.ts'
import { SessionStore } from '../src/session/store.ts'
import { startMockGateway } from './helpers/mock-gateway.ts'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

async function fixture(
  t: TestContext,
  options: {
    model: ProviderModelConfig
    settings?: string
    summary?: string
  },
) {
  const mock = await startMockGateway(() => ({ text: options.summary ?? 'SOFT SUMMARY' }))
  const home = tempDir('denia-compaction-engine-')
  const cwd = tempDir('denia-compaction-engine-cwd-')
  if (options.settings) fs.writeFileSync(path.join(home, 'settings.yaml'), options.settings)
  t.after(async () => {
    await mock.close()
    fs.rmSync(home, { recursive: true, force: true })
    fs.rmSync(cwd, { recursive: true, force: true })
  })
  const store = new SessionStore(home)
  const { id } = store.create(cwd)
  const config: AppConfig = {
    providers: [{
      id: 'fixture',
      name: 'Fixture',
      baseURL: mock.baseURL,
      protocol: 'openai-completions',
      models: [options.model],
    }],
    default: { provider: 'fixture', model: options.model.id },
  }
  const append = (event: SessionEvent) => store.append(id, event)!
  const turn = (n: number, body: string) => {
    append({ type: 'user-message', text: `input-${n}`, injected: false })
    append({ type: 'turn-start', turn: n })
    append({
      type: 'assistant-message',
      turn: n,
      step: 1,
      blocks: [{
        type: 'tool-call',
        id: `call-${n}`,
        name: 'read_file',
        arguments: JSON.stringify({ path: `src/${n}.ts` }),
      }],
    })
    append({ type: 'tool-result', turn: n, step: 1, call_id: `call-${n}`, content: body, is_error: false })
    append({
      type: 'assistant-message',
      turn: n,
      step: 1,
      blocks: [{ type: 'text', text: `answer-${n}\n${body}` }],
    })
    append({ type: 'turn-end', turn: n, reason: { kind: 'completed' } })
  }
  const body = Array.from({ length: 900 }, (_, i) => `evidence line ${i} ${'z'.repeat(40)}`).join('\n')
  for (let n = 1; n <= 4; n++) turn(n, body)
  const compact = (extra: Partial<CompactOptions> = {}) =>
    compactSession({
      store,
      config,
      sessionId: id,
      selection: { provider: 'fixture', model: options.model.id },
      ...extra,
    })
  return { mock, home, store, id, config, compact }
}

test('a declared vision model archives locally without a model call', async (t) => {
  const f = await fixture(t, {
    model: { id: 'vision', inputModalities: ['text', 'image'], contextWindow: 200_000 },
  })
  const outcome = await f.compact()
  assert.equal(outcome, 'compacted')
  assert.equal(f.mock.requests.length, 0, 'snapcompact must not call the provider')
  const events = f.store.read(f.id)!.events
  const summary = events.find((event) => event.type === 'compaction-summary')
  assert.ok(summary && summary.type === 'compaction-summary')
  if (!summary || summary.type !== 'compaction-summary') return
  assert.equal(summary.method, 'snapcompact')
  assert.equal(summary.version, 2)
  assert.ok(summary.payload_id)
  const payload = f.store.readAuxiliary(f.id, `compaction-${summary.payload_id}.json`)
  assert.ok(payload)
  const archive = JSON.parse(payload) as unknown
  assert.ok(isSnapcompactArchive(archive))
  if (!isSnapcompactArchive(archive)) return
  assert.ok(archive.frames.length > 0, 'the long history must be imaged')

  const surface = deriveSurface(events, {
    loadCompactionPayload: (id) => JSON.parse(f.store.readAuxiliary(f.id, `compaction-${id}.json`) ?? 'null'),
    archiveImages: true,
  })
  const synthetic = surface.find((item) => item.synthetic === true)
  assert.ok(synthetic)
  assert.ok(synthetic?.message.parts?.some((part) => part.type === 'image'))
  assert.ok(synthetic?.message.archive === true)

  // A later model switch to a text-only reader must not receive those frames.
  const textSurface = deriveSurface(events, {
    loadCompactionPayload: (id) => JSON.parse(f.store.readAuxiliary(f.id, `compaction-${id}.json`) ?? 'null'),
    archiveImages: false,
  })
  const textOnly = textSurface.find((item) => item.synthetic === true)
  assert.ok(textOnly)
  assert.ok(textOnly?.message.parts?.every((part) => part.type === 'text'))
  assert.ok(
    textOnly?.message.parts
      ?.map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n')
      .includes('input-1'),
    'the text fallback keeps the archived source edges',
  )
})

test('a text-only model falls back to the structured summary', async (t) => {
  const f = await fixture(t, {
    model: { id: 'text', inputModalities: ['text'], contextWindow: 200_000 },
  })
  const outcome = await f.compact()
  assert.equal(outcome, 'compacted')
  assert.equal(f.mock.requests.length, 1)
  const summary = f.store.read(f.id)!.events.find((event) => event.type === 'compaction-summary')
  assert.ok(summary && summary.type === 'compaction-summary')
  assert.equal(summary.method, 'soft')
  assert.equal(summary.summary, 'SOFT SUMMARY')
  assert.equal(summary.payload_id, undefined)
})

test('automatic maintenance uses the configured handoff method, while bare manual stays soft', async (t) => {
  const f = await fixture(t, {
    model: { id: 'text', inputModalities: ['text'], contextWindow: 200_000 },
  })
  assert.equal(await f.compact({ reason: 'threshold' }), 'compacted')
  const summary = f.store.read(f.id)!.events.find((event) => event.type === 'compaction-summary')
  assert.ok(summary && summary.type === 'compaction-summary')
  assert.equal(summary.method, 'handoff')

  // The explicit handoff mode pins the same method but is still a single pass.
  const again = await f.compact({ mode: 'handoff' })
  assert.equal(again, 'nothing-to-compact', 'the window has no new visible history')
})

test('an explicit snapcompact request on a text-only model fails instead of summarizing', async (t) => {
  const f = await fixture(t, {
    model: { id: 'text', inputModalities: ['text'], contextWindow: 200_000 },
  })
  const failures: string[] = []
  const outcome = await f.compact({
    mode: 'snapcompact',
    onFailed: (message) => failures.push(message),
  })
  assert.equal(outcome, 'failed')
  assert.equal(f.mock.requests.length, 0)
  assert.match(failures[0] ?? '', /图片/)
  assert.equal(
    f.store.read(f.id)!.events.some((event) => event.type === 'compaction-summary'),
    false,
  )
})

test('a configured remote endpoint receives the transcript and stores the summary', async (t) => {
  let received = ''
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      received = Buffer.concat(chunks).toString('utf8')
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ summary: 'REMOTE SUMMARY' }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const endpoint = `http://127.0.0.1:${address.port}/summarize`
  const f = await fixture(t, {
    model: { id: 'text', inputModalities: ['text'], contextWindow: 200_000 },
    settings: `console:\n  compaction:\n    remoteEndpoint: ${endpoint}\n`,
  })
  const outcome = await f.compact({ mode: 'remote' })
  assert.equal(outcome, 'compacted')
  assert.ok(received.includes('input-1'))
  assert.ok(received.includes('evidence line 0'))
  assert.equal(f.mock.requests.length, 0, 'the remote lane must not also call the chat provider')
  const summary = f.store.read(f.id)!.events.find((event) => event.type === 'compaction-summary')
  assert.ok(summary && summary.type === 'compaction-summary')
  assert.equal(summary.method, 'remote')
  assert.equal(summary.summary, 'REMOTE SUMMARY')
})

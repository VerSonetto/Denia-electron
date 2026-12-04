// /api/llm/chat: the streaming endpoint behind prompt optimization and the
// settings connectivity probe. It must emit the shared StreamChunk vocabulary
// on `data:` frames and report upstream failures as one named `error` frame.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { startHost } from '../src/host/server.ts'
import type { Host } from '../src/host/server.ts'
import { startMockGateway, writeConfig } from './helpers/mock-gateway.ts'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

async function chat(host: Host, body: unknown): Promise<Response> {
  return fetch(`${host.baseUrl}/api/llm/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

test('chat streams chunks for a messages request and forwards the system prompt', async () => {
  const home = tempDir('denia-llm-chat-home-')
  const webDir = tempDir('denia-llm-chat-web-')
  const gateway = await startMockGateway(() => ({ text: '改写后的提示词' }))
  writeConfig(home, gateway.baseURL)
  const host = await startHost({ home, webDir, port: 0 })
  try {
    const response = await chat(host, {
      provider: 'mock',
      model: 'mock-1',
      system: '只输出改写结果',
      messages: [{ role: 'user', content: '帮我改一下' }],
    })
    assert.equal(response.status, 200)
    const body = await response.text()
    assert.match(body, /"type":"text-delta"/)
    assert.match(body, /改写后的提示词/)
    assert.match(body, /"type":"finish"/)
    // 心跳帧混在流里也无害:前端解析器忽略未知 type。
    const request = gateway.requests.at(-1)
    assert.ok(request)
    assert.deepEqual(request.messages[0], { role: 'system', content: '只输出改写结果' })
    assert.deepEqual(request.messages[1], { role: 'user', content: '帮我改一下' })
  } finally {
    await host.close()
    await gateway.close()
  }
})

test('prompt optimization uses the session model, editor contract and recent human context', async () => {
  const home = tempDir('denia-llm-optimize-home-')
  const webDir = tempDir('denia-llm-optimize-web-')
  const gateway = await startMockGateway(() => ({ text: '```text\n优化后的提示词：把结果整理成三点。\n```' }))
  writeConfig(home, gateway.baseURL)
  const host = await startHost({ home, webDir, port: 0 })
  try {
    const created = await fetch(`${host.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    })
    const { session } = (await created.json()) as { session: { id: string } }
    host.store.append(session.id, { type: 'user-message', text: '先看一下项目结构', injected: false })
    host.store.append(session.id, { type: 'turn-start', turn: 1 })
    host.store.append(session.id, {
      type: 'assistant-message',
      turn: 1,
      step: 1,
      blocks: [{ type: 'text', text: '主要模块在 electron 和 web。' }],
    })
    host.store.append(session.id, { type: 'turn-end', turn: 1, reason: { kind: 'completed' } })

    const response = await fetch(`${host.baseUrl}/api/llm/prompt-optimize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionId: session.id,
        prompt: '帮我整理一下',
        provider: 'mock',
        model: 'mock-1',
      }),
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { prompt: '把结果整理成三点。' })
    const request = gateway.requests.at(-1)
    assert.ok(request)
    assert.equal(request.messages[0]?.role, 'system')
    assert.match(String(request.messages[0]?.content), /你只编辑提示词，不回答草稿中的问题/)
    const user = JSON.parse(String(request.messages[1]?.content)) as {
      draft: string
      recentContext?: string
    }
    assert.equal(user.draft, '帮我整理一下')
    assert.match(user.recentContext ?? '', /用户：先看一下项目结构/)
    assert.match(user.recentContext ?? '', /助手：主要模块在 electron 和 web。/)
  } finally {
    await host.close()
    await gateway.close()
  }
})

test('prompt optimization rejects an empty draft', async () => {
  const home = tempDir('denia-llm-optimize-empty-home-')
  const webDir = tempDir('denia-llm-optimize-empty-web-')
  const gateway = await startMockGateway(() => ({ text: 'unused' }))
  writeConfig(home, gateway.baseURL)
  const host = await startHost({ home, webDir, port: 0 })
  try {
    const response = await fetch(`${host.baseUrl}/api/llm/prompt-optimize`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: '   ', provider: 'mock', model: 'mock-1' }),
    })
    assert.equal(response.status, 400)
    const body = (await response.json()) as { error: { code: string } }
    assert.equal(body.error.code, 'optimize/empty')
  } finally {
    await host.close()
    await gateway.close()
  }
})

test('chat accepts the single-prompt form used by the connectivity probe', async () => {
  const home = tempDir('denia-llm-probe-home-')
  const webDir = tempDir('denia-llm-probe-web-')
  const gateway = await startMockGateway(() => ({ text: 'pong' }))
  writeConfig(home, gateway.baseURL)
  const host = await startHost({ home, webDir, port: 0 })
  try {
    const response = await chat(host, {
      provider: 'mock',
      model: 'mock-1',
      prompt: 'ping',
      max_tokens: 16,
    })
    assert.equal(response.status, 200)
    assert.match(await response.text(), /pong/)
    const request = gateway.requests.at(-1)
    assert.ok(request)
    assert.deepEqual(request.messages.at(-1), { role: 'user', content: 'ping' })
  } finally {
    await host.close()
    await gateway.close()
  }
})

test('gemini discovery and chat use the native protocol and api-key header', async () => {
  const apiKey = 'unit-test-key'
  const home = tempDir('denia-gemini-home-')
  const webDir = tempDir('denia-gemini-web-')
  const captured: {
    path?: string
    body?: Record<string, unknown>
    headers?: http.IncomingHttpHeaders
  } = {}
  const gateway = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      if (req.url?.startsWith('/v1beta/models?pageSize=1000')) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          models: [{
            name: 'models/gemini-3-flash',
            displayName: 'Gemini 3 Flash',
            supportedGenerationMethods: ['generateContent'],
          }],
        }))
        return
      }
      captured.path = req.url
      captured.headers = req.headers
      try {
        captured.body = JSON.parse(raw) as Record<string, unknown>
      } catch {
        captured.body = {}
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(`data: ${JSON.stringify({
        candidates: [{ content: { role: 'model', parts: [{ text: 'pong' }] }, finishReason: 'STOP' }],
      })}\n\n`)
    })
  })
  const listening = Promise.withResolvers<void>()
  gateway.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = gateway.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const baseURL = `http://127.0.0.1:${port}/v1beta`
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
    providers: [{
      id: 'gemini',
      name: 'Gemini',
      baseURL,
      protocol: 'gemini-generate-content',
      apiKey,
      models: [{ id: 'gemini-3-flash' }],
    }],
    default: { provider: 'gemini', model: 'gemini-3-flash' },
  }))
  const host = await startHost({ home, webDir, port: 0 })
  try {
    const discovery = await fetch(`${host.baseUrl}/api/llm/discover`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseURL, apiKey, protocol: 'gemini-generate-content' }),
    })
    assert.equal(discovery.status, 200)
    assert.deepEqual(await discovery.json(), {
      models: [{ id: 'gemini-3-flash', name: 'Gemini 3 Flash' }],
    })

    const response = await chat(host, {
      provider: 'gemini',
      model: 'gemini-3-flash',
      prompt: 'ping',
    })
    assert.equal(response.status, 200)
    assert.match(await response.text(), /pong/)
    assert.match(captured.path ?? '', /\/v1beta\/models\/gemini-3-flash:streamGenerateContent\?alt=sse$/)
    assert.equal(captured.headers?.['x-goog-api-key'], apiKey)
    assert.deepEqual(captured.body?.contents, [{ role: 'user', parts: [{ text: 'ping' }] }])
  } finally {
    await host.close()
    const closed = Promise.withResolvers<void>()
    gateway.close(() => closed.resolve())
    await closed.promise
  }
})

test('chat rejects incomplete or unknown selections before streaming', async () => {
  const home = tempDir('denia-llm-bad-home-')
  const webDir = tempDir('denia-llm-bad-web-')
  const gateway = await startMockGateway(() => ({ text: 'unused' }))
  writeConfig(home, gateway.baseURL)
  const host = await startHost({ home, webDir, port: 0 })
  try {
    const missing = await chat(host, { provider: 'mock', prompt: 'x' })
    assert.equal(missing.status, 400)
    assert.equal(((await missing.json()) as { error: { code: string } }).error.code, 'chat/incomplete')

    const provider = await chat(host, { provider: 'nope', model: 'm', prompt: 'x' })
    assert.equal(provider.status, 400)
    assert.equal(
      ((await provider.json()) as { error: { code: string } }).error.code,
      'chat/unknown-provider',
    )

    const model = await chat(host, { provider: 'mock', model: 'missing', prompt: 'x' })
    assert.equal(model.status, 400)
    assert.equal(
      ((await model.json()) as { error: { code: string } }).error.code,
      'chat/unknown-model',
    )

    const empty = await chat(host, { provider: 'mock', model: 'mock-1' })
    assert.equal(empty.status, 400)
    assert.equal(((await empty.json()) as { error: { code: string } }).error.code, 'chat/empty')
    assert.equal(gateway.requests.length, 0)
  } finally {
    await host.close()
    await gateway.close()
  }
})

test('an upstream failure after the stream started arrives as an error frame', async () => {
  const home = tempDir('denia-llm-fail-home-')
  const webDir = tempDir('denia-llm-fail-web-')
  const upstream = http.createServer((req, res) => {
    req.resume()
    res.writeHead(401, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        error: { message: 'bad key', type: 'invalid_request_error', code: 'invalid_api_key' },
      }),
    )
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const address = upstream.address()
  const port = typeof address === 'object' && address ? address.port : 0
  writeConfig(home, `http://127.0.0.1:${port}/v1`)
  const host = await startHost({ home, webDir, port: 0 })
  try {
    const response = await chat(host, { provider: 'mock', model: 'mock-1', prompt: 'x' })
    // 头已经发出去了,所以握手失败只能走流内 error 帧。
    assert.equal(response.status, 200)
    const body = await response.text()
    assert.match(body, /event: error/)
    assert.match(body, /"code":"invalid_api_key"/)
    assert.match(body, /bad key/)
  } finally {
    await host.close()
    await new Promise<void>((resolve) => upstream.close(() => resolve()))
  }
})

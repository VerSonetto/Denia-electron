// /api/llm/discover with several candidate keys: each key is tried in order,
// the first success wins, and an all-failure run reports how many keys were
// attempted. The single-key request shape must still behave exactly as before.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { startHost } from '../src/host/server.ts'
import type { Host } from '../src/host/server.ts'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

interface CapturedRequest {
  path: string
  authorization?: string
  geminiKey?: string
}

interface MockListServer {
  baseURL: string
  requests: CapturedRequest[]
  close(): Promise<void>
}

/**
 * Minimal model-list gateway: `accept(key)` decides whether a key is valid.
 * Valid keys get one model named after the key so the caller can assert which
 * key actually produced the list.
 */
async function startListServer(accept: (key: string | undefined) => boolean): Promise<MockListServer> {
  const requests: CapturedRequest[] = []
  const server = http.createServer((req, res) => {
    const authorization = req.headers.authorization
    const geminiKey = req.headers['x-goog-api-key']
    const key = typeof authorization === 'string'
      ? authorization.replace(/^Bearer\s+/i, '')
      : typeof geminiKey === 'string'
        ? geminiKey
        : undefined
    requests.push({
      path: req.url ?? '',
      ...(typeof authorization === 'string' ? { authorization } : {}),
      ...(typeof geminiKey === 'string' ? { geminiKey } : {}),
    })
    if (!accept(key)) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'bad key' } }))
      return
    }
    res.writeHead(200, { 'content-type': 'application/json' })
    // Gemini 原生的模型列表带 `?pageSize=1000`;OpenAI 兼容的没有查询串。
    if (req.url?.includes('pageSize=1000')) {
      res.end(JSON.stringify({
        models: [{
          name: `models/model-of-${key}`,
          displayName: `Model of ${key}`,
          supportedGenerationMethods: ['generateContent'],
        }],
      }))
      return
    }
    res.end(JSON.stringify({ data: [{ id: `model-of-${key}` }] }))
  })
  const listening = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

async function discover(host: Host, body: unknown): Promise<Response> {
  return fetch(`${host.baseUrl}/api/llm/discover`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function withHost(run: (host: Host) => Promise<void>): Promise<void> {
  const home = tempDir('denia-multikey-home-')
  const webDir = tempDir('denia-multikey-web-')
  const host = await startHost({ home, webDir, port: 0 })
  try {
    await run(host)
  } finally {
    await host.close()
  }
}

test('discover falls through to the next key when the first one is rejected', async () => {
  const gateway = await startListServer((key) => key === 'sk-good')
  try {
    await withHost(async (host) => {
      const response = await discover(host, {
        baseURL: gateway.baseURL,
        keys: [{ apiKey: 'sk-bad' }, { apiKey: 'sk-good' }, { apiKey: 'sk-never-tried' }],
      })
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), {
        models: [{ id: 'model-of-sk-good', name: 'model-of-sk-good' }],
      })
      // 第一把 401 后立即换第二把并返回,第三把不应被尝试。
      assert.deepEqual(
        gateway.requests.map((entry) => entry.authorization),
        ['Bearer sk-bad', 'Bearer sk-good'],
      )
    })
  } finally {
    await gateway.close()
  }
})

test('discover tries every key and reports the attempt count on total failure', async () => {
  const gateway = await startListServer(() => false)
  try {
    await withHost(async (host) => {
      const response = await discover(host, {
        baseURL: gateway.baseURL,
        keys: [{ apiKey: 'sk-a' }, { apiKey: 'sk-b' }, { apiKey: 'sk-c' }],
      })
      assert.equal(response.status, 502)
      const body = (await response.json()) as { error: { code: string; message: string } }
      assert.equal(body.error.code, 'llm/discover-failed')
      assert.match(body.error.message, /已尝试 3 把密钥/)
      assert.equal(gateway.requests.length, 3)
    })
  } finally {
    await gateway.close()
  }
})

test('discover accepts a single legacy apiKey request unchanged', async () => {
  const gateway = await startListServer((key) => key === 'sk-legacy')
  try {
    await withHost(async (host) => {
      const ok = await discover(host, { baseURL: gateway.baseURL, apiKey: 'sk-legacy' })
      assert.equal(ok.status, 200)
      assert.deepEqual(await ok.json(), {
        models: [{ id: 'model-of-sk-legacy', name: 'model-of-sk-legacy' }],
      })

      const bad = await discover(host, { baseURL: gateway.baseURL, apiKey: 'sk-wrong' })
      assert.equal(bad.status, 502)
      const body = (await bad.json()) as { error: { message: string } }
      // 旧请求只试一把,消息里不应出现多密钥措辞。
      assert.doesNotMatch(body.error.message, /把密钥/)
      assert.equal(gateway.requests.at(-1)?.authorization, 'Bearer sk-wrong')
    })
  } finally {
    await gateway.close()
  }
})

test('discover resolves each keys[] ref from credentials and tries Gemini headers', async () => {
  const gateway = await startListServer((key) => key === 'sk-gemini-good')
  try {
    await withHost(async (host) => {
      // 凭据文件里的第二把才能过:验证 ref → 明文 → 逐把尝试这条链路。
      fs.writeFileSync(
        path.join(host.home, '.credentials.yaml'),
        'version: 1\nrefs:\n  TEST_MULTI_BAD: sk-bad\n  TEST_MULTI_GOOD: sk-gemini-good\n',
      )
      const response = await discover(host, {
        baseURL: gateway.baseURL,
        protocol: 'gemini-generate-content',
        keys: [{ apiKeyEnv: 'TEST_MULTI_BAD' }, { apiKeyEnv: 'TEST_MULTI_GOOD' }],
      })
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), {
        models: [{ id: 'model-of-sk-gemini-good', name: 'Model of sk-gemini-good' }],
      })
      assert.deepEqual(
        gateway.requests.map((entry) => entry.geminiKey),
        ['sk-bad', 'sk-gemini-good'],
      )
    })
  } finally {
    await gateway.close()
  }
})

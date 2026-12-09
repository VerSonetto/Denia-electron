// 多 key 在**实际模型调用**上的行为:每一把 key 都要真的被发出去,并且密钥
// 失效时换下一把,而不是用同一把空转。
//
// 这里刻意走完整回路(会话驱动 → 适配器 → HTTP),因为只测 `resolveApiKeys`
// 证明不了"这个 key 真的进了请求":适配器只接收 provider 对象,取哪把 key
// 由 loop 决定。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SessionDriver } from '../src/agent/loop.ts'
import { loadConfig } from '../src/config.ts'
import type { Envelope } from '../src/core/wire.ts'
import { SessionStore } from '../src/session/store.ts'
import { ToolRegistry } from '../src/tools/index.ts'
import { startMockGateway } from './helpers/mock-gateway.ts'
import type { GatewayPlan, GatewayRequest } from './helpers/mock-gateway.ts'

interface Harness {
  driver: SessionDriver
  sessionId: string
  requests: GatewayRequest[]
  events(): Envelope[]
  close(): Promise<void>
}

/**
 * 写一份带多把密钥的 config.json。
 *
 * 用 `apiKey` 明文而不是凭据引用:凭据引用在测试里要额外落盘
 * `.credentials.yaml`,而这条用例关心的是"哪把 key 被选中",与来源无关。
 */
function writeMultiKeyConfig(home: string, baseURL: string, keys: string[]): void {
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({
      providers: [
        {
          id: 'mock',
          name: 'Mock',
          baseURL,
          protocol: 'openai-completions',
          models: [{ id: 'mock-1', name: 'Mock 1', contextWindow: 128_000 }],
          keys: keys.map((key, index) => ({
            ...(index === 0 ? {} : { name: `备用 ${index}` }),
            apiKey: key,
          })),
        },
      ],
      default: { provider: 'mock', model: 'mock-1' },
    }),
  )
}

/** 网关照配置的密钥列表应答;`respond` 拿到的是请求本身与它的 Authorization 头。 */
async function startHarness(
  keys: string[],
  respond: (request: GatewayRequest) => GatewayPlan,
): Promise<Harness> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-multikey-home-'))
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-multikey-cwd-'))
  const mock = await startMockGateway(respond)
  writeMultiKeyConfig(home, mock.baseURL, keys)
  const config = loadConfig(home)
  const store = new SessionStore(home)
  const session = store.create(cwd)
  const driver = new SessionDriver(store, ToolRegistry.builtin(), () => config, { maxSteps: 12 })
  driver.attachServices({
    extraSchemas: () => [],
    executeExtra: async () => undefined,
  })
  return {
    driver,
    sessionId: session.id,
    requests: mock.requests,
    events: () => store.read(session.id)?.events ?? [],
    async close() {
      driver.dispose()
      await mock.close()
    },
  }
}

/** 401 响应体(OpenAI 兼容形状),`invalid_api_key` 会被适配器映射成同名 code。 */
function unauthorized(): GatewayPlan {
  return {
    fail: {
      status: 401,
      code: 'invalid_api_key',
      body: JSON.stringify({
        error: { message: 'bad key', type: 'invalid_request_error', code: 'invalid_api_key' },
      }),
    },
  }
}

async function runTurn(harness: Harness): Promise<void> {
  await harness.driver.startTurn(harness.sessionId, '开始', {
    selection: { provider: 'mock', model: 'mock-1' },
  })
}

function turnEndKind(harness: Harness): string | undefined {
  const events = harness.events()
  const end = events.filter((event) => event.type === 'turn-end').at(-1)
  return end?.reason.kind
}

test('each request carries one of the configured keys, in configured order', async () => {
  const harness = await startHarness(['sk-first', 'sk-second'], () => ({ text: '完成。' }))
  try {
    await runTurn(harness)
    assert.equal(harness.requests.length, 1)
    assert.equal(harness.requests[0]!.authorization, 'Bearer sk-first')
  } finally {
    await harness.close()
  }
})

test('a rejected key falls through to the next key instead of failing the turn', async () => {
  const harness = await startHarness(['sk-bad', 'sk-good'], (request) =>
    request.authorization === 'Bearer sk-bad' ? unauthorized() : { text: '完成。' },
  )
  try {
    await runTurn(harness)
    // 两次请求:第一把 401,第二把成功。
    assert.equal(harness.requests.length, 2)
    assert.equal(harness.requests[0]!.authorization, 'Bearer sk-bad')
    assert.equal(harness.requests[1]!.authorization, 'Bearer sk-good')
    assert.equal(turnEndKind(harness), 'completed')
  } finally {
    await harness.close()
  }
})

test('a rotation is recorded as a retry attempt with its own reason', async () => {
  const harness = await startHarness(['sk-bad', 'sk-good'], (request) =>
    request.authorization === 'Bearer sk-bad'
      ? {
          fail: {
            status: 403,
            body: JSON.stringify({ error: { message: 'forbidden', type: 'permission_error' } }),
          },
        }
      : { text: '完成。' },
  )
  try {
    await runTurn(harness)
    const events = harness.events()
    const retries = events.filter((event) => event.type === 'retry-attempt')
    assert.equal(retries.length, 1)
    assert.match(retries[0]!.message, /切换/)
  } finally {
    await harness.close()
  }
})

test('when every key is rejected the turn fails instead of looping forever', async () => {
  const harness = await startHarness(['sk-one', 'sk-two', 'sk-three'], () => unauthorized())
  try {
    await runTurn(harness)
    assert.equal(harness.requests.length, 3, 'each key is tried exactly once')
    assert.deepEqual(
      harness.requests.map((request) => request.authorization),
      ['Bearer sk-one', 'Bearer sk-two', 'Bearer sk-three'],
    )
    assert.equal(turnEndKind(harness), 'error')
  } finally {
    await harness.close()
  }
})

test('a single key keeps the original no-rotation failure path', async () => {
  const harness = await startHarness(['sk-only'], () => unauthorized())
  try {
    await runTurn(harness)
    assert.equal(harness.requests.length, 1, 'one key never rotates')
    assert.equal(harness.requests[0]!.authorization, 'Bearer sk-only')
  } finally {
    await harness.close()
  }
})

test('a non-key failure does not rotate keys', async () => {
  const harness = await startHarness(['sk-a', 'sk-b'], (request) =>
    request.authorization === 'Bearer sk-a'
      ? {
          fail: {
            status: 400,
            body: JSON.stringify({ error: { message: 'bad request', type: 'invalid_request_error' } }),
          },
        }
      : { text: '不应被用到' },
  )
  try {
    await runTurn(harness)
    assert.equal(harness.requests.length, 1, '400 is not a key problem')
    assert.equal(harness.requests[0]!.authorization, 'Bearer sk-a')
  } finally {
    await harness.close()
  }
})

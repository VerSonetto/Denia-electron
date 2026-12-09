// 工具参数修复：可明确判定的格式修复、schema 校验把关与首次提示。
//
// 单元用例覆盖每一种允许的修法与拒绝修的情形；集成用例证明修复后的参数
// 会进入权限门、审批预览与 tool-call 日志，并且首次提示整个会话只出现一次。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { ApprovalAnswer, ApprovalBridge, ApprovalRequest } from '../src/agent/gate.ts'
import { SessionDriver } from '../src/agent/loop.ts'
import {
  TOOL_ARGUMENTS_REPAIRED_CHANNEL,
  repairToolArguments,
  validateToolArguments,
} from '../src/agent/tool-repair.ts'
import { loadConfig } from '../src/config.ts'
import type { Envelope } from '../src/core/wire.ts'
import { SessionStore } from '../src/session/store.ts'
import { ToolRegistry } from '../src/tools/index.ts'
import { writeConfig } from './helpers/mock-gateway.ts'

const LS_SCHEMA = {
  type: 'object',
  properties: {
    path: { type: 'string' },
    depth: { type: 'integer', minimum: 1, maximum: 5 },
  },
  additionalProperties: false,
}

const TODO_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    todos: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          content: { type: 'string' },
          status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
        },
        required: ['content', 'status'],
      },
    },
  },
  required: ['todos'],
}

function repaired(raw: string, schema: unknown = LS_SCHEMA) {
  const outcome = repairToolArguments(raw, schema)
  assert.equal(outcome.ok, true, `应当修复成功:${raw}`)
  return outcome as Extract<typeof outcome, { ok: true }>
}

function rejected(raw: string, schema: unknown = LS_SCHEMA) {
  const outcome = repairToolArguments(raw, schema)
  assert.equal(outcome.ok, false, `不应修复:${raw}`)
  return outcome as Extract<typeof outcome, { ok: false }>
}

test('validate: 已知关键字报错，未知关键字不误报', () => {
  assert.deepEqual(validateToolArguments({ path: '.' }, LS_SCHEMA), [])
  assert.equal(validateToolArguments({ path: 1 }, LS_SCHEMA).length, 1)
  assert.equal(validateToolArguments({ depth: 9 }, LS_SCHEMA).length, 1)
  assert.equal(validateToolArguments({ extra: 1 }, LS_SCHEMA).length, 1)
  assert.match(validateToolArguments({}, TODO_SCHEMA)[0] ?? '', /缺少必填字段/)
  // `pattern`/`format` 不在保守子集内：不认识就不报错，避免误伤。
  assert.deepEqual(
    validateToolArguments('abc', { type: 'string', pattern: '^z', format: 'uri' }),
    [],
  )
  // anyOf 只要求任一分支可通过。
  assert.deepEqual(
    validateToolArguments('x', { anyOf: [{ type: 'number' }, { type: 'string' }] }),
    [],
  )
})

test('repair: 空参数补成空对象', () => {
  const outcome = repaired('   ')
  assert.deepEqual(outcome.value, {})
  assert.ok(outcome.repairs.includes('empty-arguments'))
})

test('repair: 去掉 Markdown 代码围栏', () => {
  const fenced = repaired('```json\n{"path":"."}\n```')
  assert.deepEqual(fenced.value, { path: '.' })
  assert.ok(fenced.repairs.includes('strip-code-fence'))
  const bare = repaired('```\n{"path":"."}\n```')
  assert.deepEqual(bare.value, { path: '.' })
})

test('repair: 去掉对象与数组的尾随逗号', () => {
  const outcome = repaired('{"path":".","depth":2,}')
  assert.deepEqual(outcome.value, { path: '.', depth: 2 })
  assert.ok(outcome.repairs.includes('trailing-comma'))
  const arrayInSchema = repaired('{"todos":[{"content":"x","status":"pending"},]}', TODO_SCHEMA)
  assert.deepEqual(arrayInSchema.value, { todos: [{ content: 'x', status: 'pending' }] })
})

test('repair: 字符串里的字面换行与制表符转义', () => {
  const raw = '{"todos":[{"content":"第一行\n第二行\t结束","status":"pending"}]}'
  const outcome = repaired(raw, TODO_SCHEMA)
  assert.deepEqual(outcome.value, {
    todos: [{ content: '第一行\n第二行\t结束', status: 'pending' }],
  })
  assert.ok(outcome.repairs.includes('escape-control-chars'))
})

test('repair: 截断的字符串与括号按栈顺序补齐', () => {
  // 停在冒号或逗号后：没有值可补，不能凭空造值。
  rejected('{"path":".","depth":')
  rejected('{"path":".",')

  const closedQuote = repaired('{"path":"./src')
  assert.deepEqual(closedQuote.value, { path: './src' })
  assert.ok(closedQuote.repairs.includes('close-string'))

  const nested = repaired('{"todos":[{"content":"x","status":"pending"}', TODO_SCHEMA)
  assert.deepEqual(nested.value, { todos: [{ content: 'x', status: 'pending' }] })
  assert.ok(nested.repairs.includes('close-brackets'))

  const onlyObject = repaired('{"path": "."')
  assert.deepEqual(onlyObject.value, { path: '.' })
  assert.ok(onlyObject.repairs.includes('close-brackets'))
})

test('repair: 顶层对象后的多余尾随文本被丢弃', () => {
  const extraObject = repaired('{"path":"."}{"path":"/etc"}')
  assert.deepEqual(extraObject.value, { path: '.' })
  assert.ok(extraObject.repairs.includes('trailing-text'))

  const prose = repaired('{"path":"."} 以上是参数')
  assert.deepEqual(prose.value, { path: '.' })
})

test('repair: 单引号定界符换成双引号', () => {
  const outcome = repaired("{'path': '.', 'depth': 2}")
  assert.deepEqual(outcome.value, { path: '.', depth: 2 })
  assert.ok(outcome.repairs.includes('single-quotes'))
  // 内容里有双引号时存在定界歧义，不修。
  rejected(`{'path': 'a"b'}`)
  // 反斜杠序列换定界符后语义会变，不修。
  rejected("{'path': 'C:\\temp'}")
})

test('repair: 按 schema 修正取值形态', () => {
  const stringified = repaired(JSON.stringify(JSON.stringify({ path: '.' })))
  assert.deepEqual(stringified.value, { path: '.' })
  assert.ok(stringified.repairs.includes('string-to-object'))

  const stringifiedArray = repaired('{"todos":"[{\\"content\\":\\"x\\",\\"status\\":\\"pending\\"}]"}', TODO_SCHEMA)
  assert.deepEqual(stringifiedArray.value, { todos: [{ content: 'x', status: 'pending' }] })
  assert.ok(stringifiedArray.repairs.includes('string-to-array'))

  const number = repaired('{"path":".","depth":"3"}')
  assert.deepEqual(number.value, { path: '.', depth: 3 })
  assert.ok(number.repairs.includes('string-to-number'))

  // 非十进制数字串不做猜测（十六进制、正号、省略整数位）。
  rejected('{"path":".","depth":"0x10"}')
  rejected('{"path":".","depth":"+3"}')
  rejected('{"path":".","depth":"3.7"}')

  const boolean = repaired('{"ignore_case":"true"}', {
    type: 'object',
    properties: { ignore_case: { type: 'boolean' } },
  })
  assert.deepEqual(boolean.value, { ignore_case: true })
  assert.ok(boolean.repairs.includes('string-to-boolean'))

  const enumerated = repaired('{"todos":[{"content":"x","status":"In-Progress"}]}', TODO_SCHEMA)
  assert.deepEqual(enumerated.value, { todos: [{ content: 'x', status: 'in_progress' }] })
  assert.ok(enumerated.repairs.includes('enum-normalize'))

  const spaced = repaired('{"todos":[{"content":"x","status":"in progress"}]}', TODO_SCHEMA)
  assert.deepEqual(spaced.value, { todos: [{ content: 'x', status: 'in_progress' }] })
})

test('repair: 不补缺失的 required，也不猜枚举成员', () => {
  const missing = rejected('{"other":1}', TODO_SCHEMA)
  assert.match(missing.reason, /缺少必填字段/)

  // 枚举值归一化后必须精确命中唯一成员；`done` 不在枚举里，不能猜成 completed。
  const unknownEnum = rejected('{"todos":[{"content":"x","status":"done"}]}', TODO_SCHEMA)
  assert.match(unknownEnum.reason, /枚举/)

  // 截断后补齐虽能解析，但缺少必填字段仍不算修复成功。
  rejected('{"path":"."}', {
    type: 'object',
    properties: { path: { type: 'string' }, content: { type: 'string' } },
    required: ['path', 'content'],
  })
})

test('repair: 语义不明或不可解析时保持失败', () => {
  rejected('{"path": ".", "depth": }')
  rejected('完全不是 JSON')
  // 顶层是数组（不是参数对象）不修。
  rejected('[{"path":"."}]')
  rejected('{"path": ".", "depth": 1/2}')
})

interface RawPlan {
  text?: string
  rawCalls?: { name: string; arguments: string; id?: string }[]
  finish?: 'stop' | 'tool_calls'
}

interface GatewayRequest {
  messages: { role: string; content?: unknown }[]
}

interface RawGateway {
  baseURL: string
  requests: GatewayRequest[]
  close(): Promise<void>
}

/**
 * 调试用网关：直接发送模型给出的原始参数字符串。
 *
 * 参数修复只有在模型输出的参数本身不合法时才生效，共用 helper 会先
 * `JSON.stringify`，所以这里保留原始文本。
 */
async function startRawGateway(
  respond: (request: GatewayRequest, count: number) => RawPlan,
): Promise<RawGateway> {
  const requests: GatewayRequest[] = []
  let count = 0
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
      let body: GatewayRequest = { messages: [] }
      try {
        body = JSON.parse(raw) as GatewayRequest
      } catch {
        /* ignore */
      }
      requests.push(body)
      count += 1
      const plan = respond(body, count)
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      const write = (payload: unknown) => res.write(`data: ${JSON.stringify(payload)}\n\n`)
      write({ choices: [{ index: 0, delta: { role: 'assistant' } }] })
      if (plan.text) write({ choices: [{ index: 0, delta: { content: plan.text } }] })
      if (plan.rawCalls && plan.rawCalls.length > 0) {
        write({
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: plan.rawCalls.map((call, index) => ({
                  index,
                  id: call.id ?? `call_raw_${count}_${index}`,
                  type: 'function',
                  function: { name: call.name, arguments: call.arguments },
                })),
              },
            },
          ],
        })
      }
      write({
        choices: [
          {
            index: 0,
            delta: {},
            finish_reason: plan.finish ?? (plan.rawCalls && plan.rawCalls.length > 0 ? 'tool_calls' : 'stop'),
          },
        ],
      })
      write({ usage: { prompt_tokens: 10, completion_tokens: 5 } })
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

class FakeBridge implements ApprovalBridge {
  readonly requests: ApprovalRequest[] = []
  private readonly decide: (request: ApprovalRequest) => ApprovalAnswer
  constructor(decide: (request: ApprovalRequest) => ApprovalAnswer) {
    this.decide = decide
  }
  async request(request: ApprovalRequest): Promise<ApprovalAnswer> {
    this.requests.push(request)
    return this.decide(request)
  }
}

interface Harness {
  driver: SessionDriver
  sessionId: string
  cwd: string
  events(): Envelope[]
  close(): Promise<void>
}

async function startHarness(
  respond: (request: GatewayRequest, count: number) => RawPlan,
  bridge?: ApprovalBridge,
): Promise<Harness> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-repair-home-'))
  // 会话目录放在独立父目录下，`../outside.txt` 才能稳定落在测试自己的目录里。
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-repair-root-'))
  const cwd = path.join(root, 'project')
  fs.mkdirSync(cwd)
  const mock = await startRawGateway(respond)
  writeConfig(home, mock.baseURL)
  const config = loadConfig(home)
  const store = new SessionStore(home)
  const session = store.create(cwd)
  const driver = new SessionDriver(
    store,
    ToolRegistry.builtin(),
    () => config,
    { maxSteps: 20 },
    undefined,
    bridge ? { bridge, policy: new (await import('../src/core/exec-policy.ts')).ExecPolicy() } : undefined,
  )
  driver.attachServices({
    extraSchemas: () => [],
    executeExtra: async () => undefined,
  })
  return {
    driver,
    sessionId: session.id,
    cwd,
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

function messagesOf(events: Envelope[], channel: string): Extract<Envelope, { type: 'user-message' }>[] {
  return events.filter(
    (event): event is Extract<Envelope, { type: 'user-message' }> =>
      event.type === 'user-message' && event.channel === channel,
  )
}

function toolCallsOf(events: Envelope[]): Extract<Envelope, { type: 'tool-call' }>[] {
  return events.filter(
    (event): event is Extract<Envelope, { type: 'tool-call' }> => event.type === 'tool-call',
  )
}

test('integration: 修复后的写路径进入权限门与审批预览', async () => {
  const bridge = new FakeBridge(() => ({ choice: 'decline' }))
  const harness = await startHarness(
    (_request, count) =>
      count === 1
        ? {
            rawCalls: [
              {
                name: 'write_file',
                arguments: '```json\n{"path": "../outside.txt", "content": "x"}\n```',
              },
            ],
          }
        : { text: '结束' },
    bridge,
  )
  try {
    const events = await runTurn(harness)
    // 坏 JSON 若不修复会被当成 read（无审批）；修复后必须按真实路径询问。
    assert.equal(bridge.requests.length, 1)
    assert.equal(bridge.requests[0]?.tool, 'write_file')
    assert.equal(
      (JSON.parse(bridge.requests[0]!.argsPreview) as { path: string }).path,
      '../outside.txt',
    )
    const call = toolCallsOf(events)[0]!
    assert.deepEqual(JSON.parse(call.arguments), { path: '../outside.txt', content: 'x' })
    assert.equal(fs.existsSync(path.join(harness.cwd, '..', 'outside.txt')), false)
    assert.equal(messagesOf(events, TOOL_ARGUMENTS_REPAIRED_CHANNEL).length, 1)
  } finally {
    await harness.close()
  }
})

test('integration: 连续坏参数整个会话只注入一次提示', async () => {
  const harness = await startHarness((_request, count) => {
    if (count === 1) {
      return { rawCalls: [{ name: 'ls', arguments: '{"path":".",}' }] }
    }
    if (count === 2) {
      return { rawCalls: [{ name: 'ls', arguments: '```\n{"path": ".", "depth": 2}\n```' }] }
    }
    if (count === 3) return { text: '第一次结束' }
    // 同一会话的下一个轮次再次给出坏参数：仍然只有最初那一条提示。
    if (count === 4) {
      return { rawCalls: [{ name: 'ls', arguments: "{'path': '.'}" }] }
    }
    return { text: '第二次结束' }
  })
  try {
    await runTurn(harness)
    const events = await runTurn(harness)
    assert.equal(messagesOf(events, TOOL_ARGUMENTS_REPAIRED_CHANNEL).length, 1)
    const results = events.filter(
      (event): event is Extract<Envelope, { type: 'tool-result' }> => event.type === 'tool-result',
    )
    assert.equal(results.length, 3)
    assert.ok(results.every((result) => result.is_error === false), '修复后的调用真实执行')
  } finally {
    await harness.close()
  }
})

test('integration: 无法修复的参数仍报 bad-arguments', async () => {
  const harness = await startHarness((_request, count) =>
    count === 1
      ? { rawCalls: [{ name: 'ls', arguments: '{"path": ' }] }
      : { text: '结束' },
  )
  try {
    const events = await runTurn(harness)
    const result = events.find(
      (event): event is Extract<Envelope, { type: 'tool-result' }> => event.type === 'tool-result',
    )!
    assert.equal(result.is_error, true)
    assert.match(result.content, /参数解析失败/)
    assert.equal(result.error_identity?.code, 'bad-arguments')
    assert.equal(messagesOf(events, TOOL_ARGUMENTS_REPAIRED_CHANNEL).length, 0)
  } finally {
    await harness.close()
  }
})

test('integration: 修复后仍不符合 schema 时不执行', async () => {
  const harness = await startHarness((_request, count) =>
    count === 1
      ? {
          rawCalls: [
            {
              name: 'todo_write',
              // 围栏可去掉，但 `done` 不在枚举中：修完仍不合格，必须拒绝。
              arguments: '```json\n{"todos":[{"content":"x","status":"done"}]}\n```',
            },
          ],
        }
      : { text: '结束' },
  )
  try {
    const events = await runTurn(harness)
    const result = events.find(
      (event): event is Extract<Envelope, { type: 'tool-result' }> => event.type === 'tool-result',
    )!
    assert.equal(result.is_error, true)
    assert.equal(result.error_identity?.code, 'bad-arguments')
    assert.equal(events.filter((event) => event.type === 'todo-write').length, 0)
    assert.equal(messagesOf(events, TOOL_ARGUMENTS_REPAIRED_CHANNEL).length, 0)
  } finally {
    await harness.close()
  }
})

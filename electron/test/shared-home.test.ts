// Shared-home compatibility: the Electron host must read and write the same
// `~/.denia` documents the Rust build uses — settings.yaml, .credentials.yaml,
// projects.json and session logs (header version 0, UUID ids).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { loadConfig, resolveApiKey, resolveApiKeys, settingsDescribe } from '../src/config.ts'
import { startHost } from '../src/host/server.ts'

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'denia-shared-'))
}

const SETTINGS = `\
console:
  defaultPermissionMode: full
llm-openai:
  providers:
    alpha:
      apiKeyEnv: TEST_ALPHA_KEY
      baseURL: https://alpha.example/v1
      defaultContextWindow: 200000
      protocol: openai-completions
      models:
      - id: alpha-1
        name: Alpha 1
        inputModalities: [text, image]
        reasoningEfforts: [low, high]
      - id: alpha-off
        name: Alpha off
        reasoningEfforts: [off]
    beta:
      apiKeyEnv: TEST_BETA_KEY
      baseURL: https://beta.example
      protocol: anthropic-messages
      models:
      - id: beta-1
        name: Beta 1
`

test('settings.yaml providers and .credentials.yaml keys are picked up', async () => {
  const home = tempHome()
  fs.writeFileSync(path.join(home, 'settings.yaml'), SETTINGS)
  fs.writeFileSync(
    path.join(home, '.credentials.yaml'),
    'version: 1\nrefs:\n  TEST_ALPHA_KEY: sk-alpha\n  TEST_BETA_KEY: sk-beta\n',
  )
  const config = loadConfig(home)
  assert.deepEqual(
    config.providers.map((provider) => provider.id),
    ['alpha', 'beta'],
  )
  const alpha = config.providers[0]!
  assert.equal(alpha.baseURL, 'https://alpha.example/v1')
  assert.equal(alpha.apiKey, 'sk-alpha')
  assert.equal(alpha.models[0]?.contextWindow, undefined)
  assert.deepEqual(alpha.models[0]?.reasoningEfforts, ['low', 'high'])
  assert.equal(config.providers[1]?.protocol, 'anthropic-messages')
  assert.equal(config.providers[1]?.apiKey, 'sk-beta')
  assert.deepEqual(config.default, { provider: 'alpha', model: 'alpha-1' })

  const host = await startHost({ home, webDir: tempHome(), port: 0 })
  try {
    const catalog = (await (await fetch(`${host.baseUrl}/api/llm/catalog`)).json()) as {
      groups: { id: string; models: { id: string; reasoning?: { efforts: { id: string }[] } }[] }[]
    }
    const alpha = catalog.groups.find((entry) => entry.id === 'alpha')
    assert.deepEqual(alpha?.models.find((entry) => entry.id === 'alpha-1')?.reasoning?.efforts.map((e) => e.id), ['low', 'high'])
    assert.equal(alpha?.models.find((entry) => entry.id === 'alpha-off')?.reasoning, undefined)
  } finally {
    await host.close()
  }

  const describe = settingsDescribe(home, config)
  assert.equal(describe.documentPath, path.join(home, 'settings.yaml'))
  assert.ok(describe.namespaces.some((entry) => entry.ns === 'llm-openai'))
  assert.ok(describe.namespaces.some((entry) => entry.ns === 'console'))
})

test('projects.json keeps the Rust map+order shape and presets match shipped ones', async () => {
  const home = tempHome()
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-cwd-'))
  const webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-web-'))
  fs.writeFileSync(path.join(home, 'settings.yaml'), SETTINGS)
  const existingId = '11111111-2222-3333-4444-555555555555'
  fs.writeFileSync(
    path.join(home, 'projects.json'),
    JSON.stringify({
      initialized: true,
      order: [existingId],
      projects: {
        [existingId]: {
          id: existingId,
          path: cwd,
          title: 'Existing',
          createdAt: 1,
          sessionIds: [],
        },
      },
    }),
  )
  const host = await startHost({ home, webDir, port: 0 })
  try {
    const list = (await (await fetch(`${host.baseUrl}/api/projects`)).json()) as {
      projects: { id: string; title: string }[]
    }
    assert.equal(list.projects.length, 2)
    assert.equal(list.projects[0]?.id, existingId)
    assert.equal(list.projects[1]?.id, 'default')

    const created = await fetch(`${host.baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ dirs: [cwd], title: 'New' }),
    })
    assert.equal(created.status, 201)
    const { project } = (await created.json()) as { project: { id: string } }
    const file = JSON.parse(fs.readFileSync(path.join(home, 'projects.json'), 'utf8')) as {
      version: number
      order: string[]
      projects: Record<string, { id: string; title: string; dirs: string[] }>
    }
    assert.equal(file.version, 1)
    assert.equal(file.order[0], project.id)
    assert.ok(file.projects[project.id])
    assert.deepEqual(file.projects[project.id]?.dirs, [cwd])

    const presets = (await (await fetch(`${host.baseUrl}/api/agent-presets`)).json()) as {
      default: string
      presets: { id: string; name: string; tools?: string[] }[]
    }
    assert.equal(presets.default, 'standard')
    assert.deepEqual(
      presets.presets.map((preset) => preset.id),
      ['standard', 'creator', 'minimal'],
    )
    assert.deepEqual(presets.presets[2]?.tools, ['bash'])

    const credentials = (await (
      await fetch(`${host.baseUrl}/api/credentials?refs=TEST_ALPHA_KEY`)
    ).json()) as { credentials: Record<string, { configured: boolean; source?: string }> }
    assert.equal(credentials.credentials.TEST_ALPHA_KEY?.configured, false)
  } finally {
    await host.close()
  }
})

test('existing Rust session logs are readable and new sessions keep version 0 + UUID', async () => {
  const home = tempHome()
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-cwd-'))
  const webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-web-'))
  fs.writeFileSync(path.join(home, 'settings.yaml'), SETTINGS)

  const oldId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const dir = path.join(home, 'sessions', oldId)
  fs.mkdirSync(dir, { recursive: true })
  const header = {
    type: 'session',
    version: 0,
    id: oldId,
    created_at: 1000,
    cwd,
    sandbox: true,
  }
  const events = [
    { seq: 1, time: 1001, type: 'turn-start', turn: 1 },
    { seq: 2, time: 1002, type: 'user-message', text: '旧会话的消息', injected: false },
    { seq: 3, time: 1003, type: 'agent-preset', preset: 'minimal' },
    { seq: 4, time: 1004, type: 'session-title', title: '旧标题' },
    {
      seq: 5,
      time: 1005,
      type: 'assistant-message',
      turn: 1,
      step: 1,
      blocks: [{ type: 'text', text: '旧回复' }],
    },
    { seq: 6, time: 1006, type: 'turn-end', turn: 1, reason: { kind: 'completed' } },
  ]
  fs.writeFileSync(
    path.join(dir, 'session.jsonl'),
    [header, ...events].map((entry) => JSON.stringify(entry)).join('\n') + '\n',
  )

  const host = await startHost({ home, webDir, port: 0 })
  try {
    const list = (await (await fetch(`${host.baseUrl}/api/sessions`)).json()) as {
      sessions: { id: string; title: string | null; excerpt: string | null; agent_preset?: string }[]
    }
    const old = list.sessions.find((session) => session.id === oldId)
    assert.ok(old, 'existing session must be listed')
    assert.equal(old.title, '旧标题')
    assert.equal(old.excerpt, '旧会话的消息')
    assert.equal(old.agent_preset, 'minimal')

    const snapshot = (await (
      await fetch(`${host.baseUrl}/api/sessions/${oldId}`)
    ).json()) as { header: { version: number }; events: unknown[] }
    assert.equal(snapshot.header.version, 0)
    assert.equal(snapshot.events.length, 6)

    const created = await fetch(`${host.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd }),
    })
    const { session } = (await created.json()) as { session: { id: string } }
    assert.match(session.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    const newHeader = JSON.parse(
      fs.readFileSync(path.join(home, 'sessions', session.id, 'session.jsonl'), 'utf8').split('\n')[0]!,
    ) as { type: string; version: number }
    assert.equal(newHeader.type, 'session')
    assert.equal(newHeader.version, 0)
  } finally {
    await host.close()
  }
})

test('settings keys[] resolves every configured plaintext key in order', () => {
  const home = tempHome()
  fs.writeFileSync(
    path.join(home, 'settings.yaml'),
    `\
llm-openai:
  providers:
    multi:
      baseURL: https://multi.example/v1
      models:
      - id: multi-1
      keys:
      - name: 主账号
        apiKeyEnv: TEST_MULTI_KEY_1
      - apiKeyEnv: TEST_MULTI_KEY_2
      - name: 占位
  `,
  )
  fs.writeFileSync(
    path.join(home, '.credentials.yaml'),
    'version: 1\nrefs:\n  TEST_MULTI_KEY_1: sk-one\n  TEST_MULTI_KEY_2: sk-two\n',
  )
  const provider = loadConfig(home).providers[0]!
  assert.deepEqual(provider.keys, [
    { name: '主账号', ref: 'TEST_MULTI_KEY_1', apiKey: 'sk-one' },
    { ref: 'TEST_MULTI_KEY_2', apiKey: 'sk-two' },
    { name: '占位' },
  ])
  assert.deepEqual(resolveApiKeys(provider), ['sk-one', 'sk-two'])
  // 主 key 仍是第一把已解析的明文,旧调用点行为不变。
  assert.equal(resolveApiKey(provider), 'sk-one')
})

test('legacy single apiKeyEnv still yields exactly one resolved key', () => {
  const home = tempHome()
  fs.writeFileSync(path.join(home, 'settings.yaml'), SETTINGS)
  fs.writeFileSync(
    path.join(home, '.credentials.yaml'),
    'version: 1\nrefs:\n  TEST_ALPHA_KEY: sk-alpha\n  TEST_BETA_KEY: sk-beta\n',
  )
  const alpha = loadConfig(home).providers[0]!
  // 兼容:旧配置合成唯一槽位,apiKeyEnv/apiKey 字段原样保留。
  assert.equal(alpha.apiKeyEnv, 'TEST_ALPHA_KEY')
  assert.equal(alpha.apiKey, 'sk-alpha')
  assert.deepEqual(alpha.keys, [{ ref: 'TEST_ALPHA_KEY', apiKey: 'sk-alpha' }])
  assert.deepEqual(resolveApiKeys(alpha), ['sk-alpha'])
})

test('keys[] entries with empty name/ref and duplicates never emit blank keys', () => {
  const home = tempHome()
  fs.writeFileSync(
    path.join(home, 'settings.yaml'),
    `\
llm-openai:
  providers:
    dup:
      baseURL: https://dup.example/v1
      models:
      - id: dup-1
      keys:
      - name: ''
        apiKeyEnv: TEST_DUP_KEY
      - name: dup-copy
        apiKeyEnv: TEST_DUP_KEY
      - apiKeyEnv: ''
      - name: '  '
  `,
  )
  fs.writeFileSync(
    path.join(home, '.credentials.yaml'),
    'version: 1\nrefs:\n  TEST_DUP_KEY: sk-dup\n',
  )
  const provider = loadConfig(home).providers[0]!
  // 空名存为 undefined;完全空的条目(无 name/ref/apiKey)直接丢弃。
  assert.deepEqual(provider.keys, [
    { ref: 'TEST_DUP_KEY', apiKey: 'sk-dup' },
    { name: 'dup-copy', ref: 'TEST_DUP_KEY', apiKey: 'sk-dup' },
  ])
  // 重复明文只算一把,且绝不出空串。
  assert.deepEqual(resolveApiKeys(provider), ['sk-dup'])
})

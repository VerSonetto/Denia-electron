// Plan-mode delegation: ordinary dispatch is disabled, the dedicated research
// tool is fixed read-only, and a parent entering plan stops existing execution
// children instead of letting their frozen grants keep writing.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { PermissionState } from '../src/core/permission.ts'
import { presetState } from '../src/core/permission.ts'
import type { Envelope } from '../src/core/wire.ts'
import { startHost } from '../src/host/server.ts'
import { ProfileStore } from '../src/subagents/profiles.ts'
import { SubagentRuntime } from '../src/subagents/runtime.ts'
import type { SubagentDriverPort } from '../src/subagents/runtime.ts'
import { SessionStore } from '../src/session/store.ts'
import { childExecutionDenial } from '../src/subagents/types.ts'
import { startMockGateway, lastToolContents, lastUserText, writeConfig } from './helpers/mock-gateway.ts'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

async function waitFor<T>(fn: () => Promise<T | null> | T | null, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await fn()
    if (value !== null && value !== undefined) return value
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error('condition not met in time')
}

function planState(): PermissionState {
  return presetState('project-write', 'plan')
}

function runtimeHarness(initial: PermissionState): {
  store: SessionStore
  runtime: SubagentRuntime
  parentId: string
  setPermission(state: PermissionState): void
  cancelled: string[]
} {
  const home = tempDir('denia-plan-home-')
  const cwd = tempDir('denia-plan-cwd-')
  const store = new SessionStore(home)
  const cancelled: string[] = []
  let permission = initial
  const port: SubagentDriverPort = {
    startTurn: async () => {},
    cancel: (sessionId) => {
      cancelled.push(sessionId)
      return true
    },
    isRunning: () => false,
    append: (sessionId, event) => store.append(sessionId, event),
    permissionStateOf: () => permission,
  }
  const runtime = new SubagentRuntime(store, new ProfileStore(home), port)
  runtime.setToolNames(() => [
    'read_file',
    'read_tool_output',
    'ls',
    'glob',
    'grep',
    'skill',
    'write_file',
    'edit',
    'bash',
    'job_start',
    'todo_write',
    'send_message',
    'spawn_agent',
    'spawn_plan_agent',
    'fork_agent',
    'create_subagent',
    'interrupt_agent',
    'list_agents',
    'wait_agent',
    'exit_plan',
  ])
  const parent = store.create(cwd, { sandbox: true })
  return {
    store,
    runtime,
    parentId: parent.id,
    setPermission: (next) => {
      permission = next
    },
    cancelled,
  }
}

const SELECTION = { provider: 'mock', model: 'mock-1' }

test('plan mode hides ordinary dispatch and exposes only the read-only tool', () => {
  const harness = runtimeHarness(planState())
  const names = harness.runtime.toolSchemas(harness.parentId).map((schema) => schema.name)
  assert.ok(names.includes('spawn_plan_agent'), names.join(','))
  for (const forbidden of ['spawn_agent', 'fork_agent', 'create_subagent']) {
    assert.ok(!names.includes(forbidden), `${forbidden} must not be exposed in plan mode`)
  }
})

test('ordinary spawn is refused in plan mode, including via direct runtime calls', async () => {
  const harness = runtimeHarness(planState())
  await assert.rejects(
    () =>
      harness.runtime.spawn(
        harness.parentId,
        { prompt: 'write it', profile_id: 'builtin:develop' },
        { cwd: tempDir('denia-plan-cwd-'), selection: SELECTION },
        false,
      ),
    (error: unknown) =>
      error instanceof Error && /计划模式禁止派遣可执行子代理/.test(error.message),
  )
  assert.equal(
    harness.store.list().filter((entry) => entry.parent_session === harness.parentId).length,
    0,
  )
})

test('plan dispatch is fixed read-only and rejects widening arguments', async () => {
  const harness = runtimeHarness(planState())
  const cwd = tempDir('denia-plan-cwd-')
  const spawned = await harness.runtime.spawn(
    harness.parentId,
    { prompt: '调研调用链' },
    { cwd, selection: SELECTION },
    false,
    true,
  )
  const childId = spawned.childId as string
  const descriptor = harness.store.header(childId)?.subagent
  assert.equal(descriptor?.mode, 'plan')
  assert.equal(descriptor?.permissionCeiling, 'read-only')
  assert.ok(descriptor?.effectiveTools?.includes('read_file'))
  for (const forbidden of ['write_file', 'edit', 'bash', 'job_start', 'browser', 'mcp_list']) {
    assert.ok(!descriptor?.effectiveTools?.includes(forbidden), `${forbidden} must not be granted`)
  }
  assert.equal(
    harness.store
      .read(childId)
      ?.events.some((event) => event.type === 'permission-selection' && event.sandbox === 'read-only'),
    true,
  )

  await assert.rejects(
    () =>
      harness.runtime.spawn(
        harness.parentId,
        { prompt: 'x', profile_id: 'builtin:develop' },
        { cwd, selection: SELECTION },
        false,
        true,
      ),
    (error: unknown) => error instanceof Error && /不允许：profile_id/.test(error.message),
  )
})

test('plan research child cannot execute a hidden write tool', async () => {
  const harness = runtimeHarness(planState())
  const cwd = tempDir('denia-plan-cwd-')
  const spawned = await harness.runtime.spawn(
    harness.parentId,
    { prompt: '只读' },
    { cwd, selection: SELECTION },
    false,
    true,
  )
  const childId = spawned.childId as string
  const descriptor = harness.store.header(childId)?.subagent
  assert.ok(descriptor)
  assert.match(childExecutionDenial(descriptor, 'write_file') ?? '', /只读工具/)
  assert.match(childExecutionDenial(descriptor, 'bash') ?? '', /只读工具/)
  assert.equal(childExecutionDenial(descriptor, 'read_file'), null)
})

test('entering plan stops execution children and blocks waking them', async () => {
  const harness = runtimeHarness(presetState('project-write'))
  const cwd = tempDir('denia-plan-cwd-')
  const spawned = await harness.runtime.spawn(
    harness.parentId,
    { prompt: 'implement', profile_id: 'builtin:develop' },
    { cwd, selection: SELECTION },
    false,
  )
  const childId = spawned.childId as string

  harness.setPermission(planState())
  harness.runtime.enforcePlan(harness.parentId)
  assert.deepEqual(harness.cancelled, [childId])

  const planChild = await harness.runtime.spawn(
    harness.parentId,
    { prompt: 'research' },
    { cwd, selection: SELECTION },
    false,
    true,
  )
  const planChildId = planChild.childId as string

  assert.throws(
    () => harness.runtime.send(harness.parentId, childId, 'continue'),
    /计划模式不能唤醒可执行子代理/,
  )
  assert.doesNotThrow(() => harness.runtime.send(harness.parentId, planChildId, 'report'))
})

test('a preset without the subagent feature cannot reach the plan tool', async () => {
  const home = tempDir('denia-plan-preset-home-')
  const cwd = tempDir('denia-plan-preset-cwd-')
  fs.mkdirSync(path.join(home, 'agent-presets', 'no-agents'), { recursive: true })
  fs.writeFileSync(
    path.join(home, 'agent-presets', 'no-agents', 'preset.yml'),
    ['features:', '  subagents: false', ''].join(String.fromCharCode(10)),
  )
  const store = new SessionStore(home)
  const parent = store.create(cwd, { sandbox: true })
  store.append(parent.id, { type: 'agent-preset', preset: 'no-agents' })
  const runtime = new SubagentRuntime(store, new ProfileStore(home), {
    startTurn: async () => {},
    cancel: () => false,
    isRunning: () => false,
    append: (id, event) => store.append(id, event),
    permissionStateOf: () => planState(),
  })
  runtime.setToolNames(() => ['read_file', 'spawn_agent', 'spawn_plan_agent', 'fork_agent'])
  await assert.rejects(
    () =>
      runtime.spawn(
        parent.id,
        { prompt: 'research' },
        { cwd, selection: SELECTION },
        false,
        true,
      ),
    (error: unknown) => error instanceof Error && /当前预设没有开放计划模式委派工具/.test(error.message),
  )
})

test('a restart does not resume an execution child whose parent is in plan', async () => {
  const harness = runtimeHarness(presetState('project-write'))
  const cwd = tempDir('denia-plan-cwd-')
  const spawned = await harness.runtime.spawn(
    harness.parentId,
    { prompt: 'implement', profile_id: 'builtin:develop' },
    { cwd, selection: SELECTION },
    false,
  )
  const childId = spawned.childId as string
  assert.equal(harness.runtime.blockedByParentPlan(childId), false)

  harness.setPermission(planState())
  assert.equal(harness.runtime.blockedByParentPlan(childId), true)

  const planChild = await harness.runtime.spawn(
    harness.parentId,
    { prompt: 'research' },
    { cwd, selection: SELECTION },
    false,
    true,
  )
  assert.equal(harness.runtime.blockedByParentPlan(planChild.childId as string), false)
  assert.equal(harness.runtime.blockedByParentPlan(harness.parentId), false)
})

test('plan parent: research child runs, hidden writes are refused, exit restores dispatch', async () => {
  const home = tempDir('denia-plan-host-home-')
  const cwd = tempDir('denia-plan-host-cwd-')
  const webDir = tempDir('denia-plan-host-web-')
  const target = path.join(cwd, 'should-not-exist.txt')
  const mock = await startMockGateway((request) => {
    const user = lastUserText(request)
    const toolText = lastToolContents(request).join('\n')
    if (user.includes('委派任务')) {
      if (toolText.includes('[工具错误]')) return { text: 'child saw refusal' }
      return {
        calls: [
          {
            name: 'write_file',
            arguments: { path: target, content: 'written in plan mode' },
          },
        ],
      }
    }
    if (user.includes('[子代理执行结束]')) return { text: 'noted' }
    if (user.includes('plan-delegate')) {
      if (toolText.includes('"childId"')) return { text: 'parent done' }
      return { calls: [{ name: 'spawn_plan_agent', arguments: { prompt: '调研实现', description: '调研' } }] }
    }
    if (user.includes('exec-delegate')) {
      if (toolText.includes('"qualifiedId":"builtin:develop"')) return { text: 'parent done' }
      return { calls: [{ name: 'spawn_agent', arguments: { prompt: '实现', profile_id: 'builtin:develop' } }] }
    }
    return { text: 'idle' }
  })
  writeConfig(home, mock.baseURL)
  const host = await startHost({ home, webDir, port: 0 })
  try {
    const created = await fetch(`${host.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cwd }),
    })
    const parentId = ((await created.json()) as { session: { id: string } }).session.id
    const changed = await fetch(`${host.baseUrl}/api/sessions/${parentId}/permission`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'plan' }),
    })
    assert.equal(changed.status, 200)

    const prompted = await fetch(`${host.baseUrl}/api/sessions/${parentId}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'plan-delegate', provider: 'mock', model: 'mock-1' }),
    })
    assert.equal(prompted.status, 202)

    const child = await waitFor(async () => {
      const response = await fetch(`${host.baseUrl}/api/sessions`)
      const body = (await response.json()) as {
        sessions: { id: string; parent_session?: string; subagent?: { mode?: string } }[]
      }
      return body.sessions.find((entry) => entry.parent_session === parentId) ?? null
    })
    assert.equal(child.subagent?.mode, 'plan')

    const childSnapshot = await waitFor(async () => {
      const response = await fetch(`${host.baseUrl}/api/sessions/${child.id}`)
      const body = (await response.json()) as { events: Envelope[] }
      const refused = body.events.some(
        (event) => event.type === 'tool-result' && event.content.includes('计划模式调研子代理只能使用只读工具'),
      )
      return refused ? body : null
    })
    assert.ok(childSnapshot)
    assert.equal(fs.existsSync(target), false, 'a plan child must not write through a hidden tool')

    await waitFor(async () => (host.driver.isRunning(parentId) ? null : true))

    // Exit plan mode: ordinary dispatch works again.
    await fetch(`${host.baseUrl}/api/sessions/${parentId}/permission`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mode: 'auto-edit' }),
    })
    const execPrompted = await fetch(`${host.baseUrl}/api/sessions/${parentId}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'exec-delegate', provider: 'mock', model: 'mock-1' }),
    })
    assert.equal(execPrompted.status, 202, await execPrompted.text())
    const executionChild = await waitFor(async () => {
      const response = await fetch(`${host.baseUrl}/api/sessions`)
      const body = (await response.json()) as {
        sessions: { id: string; parent_session?: string; subagent?: { mode?: string } }[]
      }
      return body.sessions.find(
        (entry) => entry.parent_session === parentId && entry.subagent?.mode !== 'plan',
      ) ?? null
    })
    assert.equal(executionChild.subagent?.mode, 'spawn')
  } finally {
    await host.close()
    await mock.close()
  }
})

// Hot reload: editing a local config document must update the model catalog
// and push `settings-updated` without restarting the host.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { Host } from '../src/host/server.ts'
import { startHost } from '../src/host/server.ts'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeConfig(home: string, modelIds: string[]): void {
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({
      providers: [{
        id: 'local',
        name: 'Local',
        baseURL: 'http://127.0.0.1:1/v1',
        protocol: 'openai-completions',
        models: modelIds.map((id) => ({ id, name: id })),
      }],
      default: { provider: 'local', model: modelIds[0] },
    }),
  )
}

function settingsDocument(modelId: string): string {
  return `\
llm-openai:
  providers:
    local:
      baseURL: http://127.0.0.1:1/v1
      protocol: openai-completions
      models:
      - id: ${modelId}
        name: ${modelId}
`
}

async function catalogModels(host: Host): Promise<string[]> {
  const body = (await (await fetch(`${host.baseUrl}/api/llm/catalog`)).json()) as {
    groups: { id: string; models: { id: string }[] }[]
  }
  return body.groups.find((group) => group.id === 'local')?.models.map((model) => model.id) ?? []
}

interface EventBatch {
  seq: number
  events: { type: string }[]
}

async function pollEvents(host: Host, after: number, wait: number): Promise<EventBatch> {
  const response = await fetch(`${host.baseUrl}/api/events/poll?wait=${wait}&after=${after}`)
  return (await response.json()) as EventBatch
}

/**
 * Wait for the watcher broadcast. The long-poll is driven by the broadcast
 * itself, so the test never sleeps on a guessed fs.watch latency. The caller
 * samples the sequence before writing so a very fast reload cannot slip past.
 */
async function waitForSettingsUpdated(host: Host, after: number): Promise<void> {
  const deadline = Date.now() + 10_000
  let cursor = after
  while (Date.now() < deadline) {
    const batch = await pollEvents(host, cursor, 5)
    cursor = batch.seq
    if (batch.events.some((event) => event.type === 'settings-updated')) return
  }
  assert.fail('no settings-updated event before timeout')
}

test('editing config.json updates the model catalog and broadcasts settings-updated', async () => {
  const home = tempDir('denia-hot-config-')
  const webDir = tempDir('denia-hot-web-')
  writeConfig(home, ['model-a'])
  const host = await startHost({ home, webDir, port: 0 })
  try {
    assert.deepEqual(await catalogModels(host), ['model-a'])
    const after = (await pollEvents(host, 0, 0)).seq
    writeConfig(home, ['model-b'])
    await waitForSettingsUpdated(host, after)
    assert.deepEqual(await catalogModels(host), ['model-b'])
  } finally {
    await host.close()
  }
})

test('editing settings.yaml updates the fallback model list without restart', async () => {
  const home = tempDir('denia-hot-settings-')
  const webDir = tempDir('denia-hot-settings-web-')
  fs.writeFileSync(path.join(home, 'settings.yaml'), settingsDocument('alpha-1'))
  const host = await startHost({ home, webDir, port: 0 })
  try {
    assert.deepEqual(await catalogModels(host), ['alpha-1'])
    const after = (await pollEvents(host, 0, 0)).seq
    fs.writeFileSync(path.join(home, 'settings.yaml'), settingsDocument('beta-1'))
    await waitForSettingsUpdated(host, after)
    assert.deepEqual(await catalogModels(host), ['beta-1'])
  } finally {
    await host.close()
  }
})

// Problem 2 regressions: secrets never leave the host.
//   - /api/credentials/:ref/value only reads refs a provider declares;
//   - /api/settings redacts inline provider keys and MCP env/headers;
//   - remote callers get neither the credential surface nor host paths.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { loadConfig, settingsDescribe } from '../src/config.ts'
import { rawFetch } from './helpers/host-auth.ts'
import { startSecureHost, tempDir, tokenHeaders } from './helpers/security-host.ts'

test('credentials endpoint only reads refs declared by providers', async () => {
  const home = tempDir('denia-security-credentials-')
  const declaredRef = 'DENIA_TEST_DECLARED_KEY'
  const undeclaredRef = 'DENIA_TEST_UNDECLARED_KEY'
  const declaredValue = 'denia-declared-secret-value'
  const undeclaredValue = 'denia-undeclared-secret-value'
  process.env[declaredRef] = declaredValue
  process.env[undeclaredRef] = undeclaredValue
  fs.writeFileSync(
    path.join(home, 'config.json'),
    JSON.stringify({
      providers: [
        {
          id: 'local',
          name: 'Local',
          baseURL: 'https://gateway.example.test/v1',
          apiKeyEnv: declaredRef,
          protocol: 'openai-completions',
          models: [{ id: 'mock-1' }],
        },
      ],
      default: { provider: 'local', model: 'mock-1' },
    }),
    'utf8',
  )
  const host = await startSecureHost(home)
  try {
    const allowed = await rawFetch(
      `${host.baseUrl}/api/credentials/${declaredRef}/value`,
      { headers: tokenHeaders(host) },
    )
    assert.equal(allowed.status, 200)
    assert.equal(((await allowed.json()) as { value: string }).value, declaredValue)

    const denied = await rawFetch(
      `${host.baseUrl}/api/credentials/${undeclaredRef}/value`,
      { headers: tokenHeaders(host) },
    )
    assert.equal(denied.status, 404)
    const deniedText = await denied.text()
    assert.equal(deniedText.includes(undeclaredValue), false)

    // The settings snapshot must not carry the resolved key either.
    const settings = await rawFetch(`${host.baseUrl}/api/settings`, {
      headers: tokenHeaders(host),
    })
    assert.equal(settings.status, 200)
    const settingsText = await settings.text()
    assert.equal(settingsText.includes(declaredValue), false)
    assert.equal(settingsText.includes(undeclaredValue), false)
  } finally {
    await host.close()
    delete process.env[declaredRef]
    delete process.env[undeclaredRef]
  }
})

test('settings describe redacts inline provider/MCP secrets and hides host paths remotely', () => {
  const home = tempDir('denia-security-settings-')
  const providerSecret = 'sk-inline-provider-secret'
  const mcpEnvSecret = 'mcp-env-secret'
  const mcpHeaderSecret = 'mcp-header-secret'
  fs.writeFileSync(
    path.join(home, 'settings.yaml'),
    [
      'console:',
      '  theme: dark',
      'llm-openai:',
      '  providers:',
      '    local:',
      '      baseURL: https://gateway.example.test/v1',
      `      apiKey: ${providerSecret}`,
      '      apiKeyEnv: DECLARED_REF',
      '      models:',
      '        - id: mock-1',
      'mcp:',
      '  servers:',
      '    - id: search',
      '      transport: stdio',
      '      command: node',
      '      env:',
      `        SEARCH_TOKEN: ${mcpEnvSecret}`,
      '      headers:',
      `        Authorization: ${mcpHeaderSecret}`,
      '',
    ].join('\n'),
    'utf8',
  )
  const config = loadConfig(home)
  const local = settingsDescribe(home, config)
  const localText = JSON.stringify(local)
  assert.equal(localText.includes(providerSecret), false)
  assert.equal(localText.includes(mcpEnvSecret), false)
  assert.equal(localText.includes(mcpHeaderSecret), false)
  assert.equal(local.documentPath, path.join(home, 'settings.yaml'))

  const llm = local.namespaces.find((entry) => entry.ns === 'llm-openai')
  const provider = (llm?.value as { providers?: Record<string, Record<string, unknown>> })
    .providers?.local
  assert.equal(provider?.apiKey, undefined)
  assert.equal(provider?.apiKeyEnv, 'DECLARED_REF')
  const mcp = local.namespaces.find((entry) => entry.ns === 'mcp')
  const server = (mcp?.value as { servers?: Array<Record<string, unknown>> }).servers?.[0]
  assert.deepEqual(server?.env, { SEARCH_TOKEN: '' })
  assert.deepEqual(server?.headers, { Authorization: '' })
  // The metadata still tells the UI which secret slots are populated.
  assert.ok((llm?.secrets ?? []).some((entry) => entry.path.includes('apiKey') && entry.set))
  assert.ok(
    (mcp?.secrets ?? []).some(
      (entry) => entry.path.join('.') === 'servers.0.env.SEARCH_TOKEN' && entry.set,
    ),
  )

  const remote = settingsDescribe(home, config, { remote: true })
  assert.equal('documentPath' in remote, false)
  assert.equal(JSON.stringify(remote).includes(providerSecret), false)
})

test('editing settings keeps inline secrets the describe endpoint never returned', async () => {
  const home = tempDir('denia-security-settings-write-')
  const inlineSecret = 'sk-keep-me'
  fs.writeFileSync(
    path.join(home, 'settings.yaml'),
    [
      'llm-openai:',
      '  providers:',
      '    local:',
      '      baseURL: https://gateway.example.test/v1',
      `      apiKey: ${inlineSecret}`,
      '      models:',
      '        - id: mock-1',
      '',
    ].join('\n'),
    'utf8',
  )
  const host = await startSecureHost(home)
  try {
    const patch = await rawFetch(`${host.baseUrl}/api/settings/llm-openai`, {
      method: 'PATCH',
      headers: tokenHeaders(host, { 'content-type': 'application/json' }),
      // What the UI sends after reading the redacted describe response.
      body: JSON.stringify({
        value: {
          providers: {
            local: {
              baseURL: 'https://gateway.example.test/v1',
              apiKeyEnv: 'DECLARED_REF',
              models: [{ id: 'mock-1' }],
            },
          },
        },
      }),
    })
    assert.equal(patch.status, 200)
    const document = fs.readFileSync(path.join(home, 'settings.yaml'), 'utf8')
    assert.equal(document.includes(inlineSecret), true)
  } finally {
    await host.close()
  }
})

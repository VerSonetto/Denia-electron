// Capability resolution is the gate for every lossy compaction method. These
// tests defend the conservative defaults: undeclared vision stays unknown, a
// custom OpenAI-compatible gateway is not treated as the official compaction
// endpoint, and image pricing never falls back to base64 length.

import assert from 'node:assert/strict'
import test from 'node:test'

import type { ProviderConfig } from '../src/config.ts'
import {
  estimateImageTokens,
  imageSizeOf,
  resolveModelCapabilities,
  resolveNativeCompaction,
  resolveVisionSupport,
} from '../src/llm/capabilities.ts'

const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='

function provider(overrides: Partial<ProviderConfig> = {}): ProviderConfig {
  return {
    id: 'fixture',
    name: 'Fixture',
    baseURL: 'https://example.test/v1',
    protocol: 'openai-completions',
    models: [{ id: 'model-a' }],
    ...overrides,
  }
}

test('vision is resolved from the model, then the provider, and never guessed', () => {
  const declared = provider({ models: [{ id: 'model-a', inputModalities: ['text', 'image'] }] })
  assert.deepEqual(resolveVisionSupport(declared, 'model-a'), { vision: 'yes', source: 'model' })

  const textOnly = provider({ models: [{ id: 'model-a', inputModalities: ['text'] }] })
  assert.deepEqual(resolveVisionSupport(textOnly, 'model-a'), { vision: 'no', source: 'model' })

  const inherited = provider({ inputModalities: ['image'] })
  assert.deepEqual(resolveVisionSupport(inherited, 'model-a'), { vision: 'yes', source: 'provider' })

  const unknown = provider()
  assert.deepEqual(resolveVisionSupport(unknown, 'model-a'), { vision: 'unknown', source: 'none' })
})

test('image pricing uses dimensions and the reader family, not the encoded string', () => {
  const image = { mime: 'image/png', data: PNG_1X1 }
  assert.deepEqual(imageSizeOf(image), { width: 1, height: 1 })
  assert.equal(estimateImageTokens(image, 'openai'), 255)
  assert.equal(estimateImageTokens(image, 'anthropic'), 200)
  assert.equal(estimateImageTokens(image, 'google'), 1120)
  assert.equal(estimateImageTokens(image, 'unknown'), 1600)
  // Undecodable payloads keep the conservative planning number.
  assert.equal(
    estimateImageTokens({ mime: 'image/png', data: 'AAAA' }, 'openai'),
    1600,
  )
  assert.equal(estimateImageTokens({ mime: 'text/plain', data: 'AAAA' }, 'openai'), 0)
})

test('native compaction is declared per route, not inferred from the protocol alone', () => {
  const official = provider({
    id: 'openai',
    baseURL: 'https://api.openai.com/v1',
    protocol: 'openai-responses',
  })
  assert.equal(resolveNativeCompaction(official, 'model-a').kind, 'openai-v2')

  const gateway = provider({ protocol: 'openai-responses' })
  assert.equal(resolveNativeCompaction(gateway, 'model-a').kind, 'none')

  const explicit = provider({
    protocol: 'openai-responses',
    models: [{
      id: 'model-a',
      remoteCompaction: { enabled: true, endpoint: 'https://compact.example/v1/responses/compact' },
    }],
  })
  assert.deepEqual(resolveNativeCompaction(explicit, 'model-a'), {
    kind: 'openai-v1',
    endpoint: 'https://compact.example/v1/responses/compact',
  })

  const optedOut = provider({
    id: 'openai',
    baseURL: 'https://api.openai.com/v1',
    protocol: 'openai-responses',
    models: [{ id: 'model-a', remoteCompaction: { enabled: false } }],
  })
  assert.equal(resolveNativeCompaction(optedOut, 'model-a').kind, 'none')
})

test('capabilities keep an unknown vision answer distinct from a text-only one', () => {
  const unknown = resolveModelCapabilities(provider(), 'model-a')
  assert.equal(unknown.vision, 'unknown')
  assert.equal(unknown.wireSupportsImages, true)

  const text = resolveModelCapabilities(
    provider({ models: [{ id: 'model-a', inputModalities: ['text'] }] }),
    'model-a',
  )
  assert.equal(text.vision, 'no')
})

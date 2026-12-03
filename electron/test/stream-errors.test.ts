// Overflow classification decides whether a failed request may be retried after
// compaction. A media/byte rejection must not be mistaken for a token overflow.

import assert from 'node:assert/strict'
import test from 'node:test'

import { isContextOverflowError } from '../src/agent/stream-errors.ts'
import { LlmRequestError } from '../src/llm/types.ts'

test('token/context overflow is recognized across provider wording', () => {
  assert.equal(
    isContextOverflowError(new LlmRequestError('maximum context length is 128000 tokens', 'invalid_request_error', 400)),
    true,
  )
  assert.equal(
    isContextOverflowError(new LlmRequestError('prompt is too long', 'context_too_large', 400)),
    true,
  )
  assert.equal(
    isContextOverflowError(new Error('the model reported model_context_window_exceeded')),
    true,
  )
})

test('media, rate-limit and server failures stay out of overflow recovery', () => {
  assert.equal(
    isContextOverflowError(new LlmRequestError('image exceeds the maximum size', 'invalid_image', 413)),
    false,
  )
  assert.equal(
    isContextOverflowError(new LlmRequestError('too many requests', 'rate_limit', 429)),
    false,
  )
  assert.equal(
    isContextOverflowError(new LlmRequestError('context window backend unavailable', 'server_error', 503)),
    false,
  )
  assert.equal(isContextOverflowError(new Error('socket closed')), false)
})

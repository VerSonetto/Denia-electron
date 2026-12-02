// Adapter-level tests for the two non-completions protocols.
//
// Each mock speaks exactly the event vocabulary the adapter claims to handle;
// assertions cover the shared chunk vocabulary (what the UI folds) plus the
// request shape (system/tools/max_tokens) that providers actually receive.

import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'

import { deriveHistory } from '../src/agent/history.ts'
import type { ChatMessage, ContentBlock, StreamChunk } from '../src/core/wire.ts'
import {
  applyAnthropicMessageCaching,
  normalizePromptCacheKey,
  type WireCacheMeta,
} from '../src/llm/cache.ts'
import { streamFor, LlmRequestError } from '../src/llm/index.ts'
import type { ProviderConfig } from '../src/config.ts'

const sse = (payload: unknown, event?: string) =>
  `${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(payload)}\n\n`

interface Captured {
  path: string
  body: Record<string, unknown>
  headers?: http.IncomingHttpHeaders
}

async function startMock(handler: (path: string, body: Record<string, unknown>) => string, captured: Captured): Promise<{ baseURL: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      let body: Record<string, unknown> = {}
      try {
        body = JSON.parse(raw) as Record<string, unknown>
      } catch {
        /* ignore */
      }
      captured.path = req.url ?? ''
      captured.body = body
      captured.headers = req.headers
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(handler(req.url ?? '', body))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

function provider(
  protocol: ProviderConfig['protocol'],
  baseURL: string,
  options: Partial<ProviderConfig> = {},
): ProviderConfig {
  return {
    id: 'mock',
    name: 'Mock',
    baseURL,
    protocol,
    models: [{ id: 'mock-1' }],
    ...options,
  }
}

async function collect(stream: AsyncGenerator<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

test('openai-responses maps event stream to shared chunks', async () => {
  const captured: Captured = { path: '', body: {} }
  const mock = await startMock((path) => {
    assert.match(path, /\/v1\/responses$/)
    return [
      sse({ type: 'response.created' }),
      sse({ type: 'response.output_item.added', output_index: 0, item: { id: 'msg_1', type: 'message', role: 'assistant' } }),
      sse({ type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, delta: '你好' }),
      sse({ type: 'response.output_item.done', output_index: 0, item: { id: 'msg_1', type: 'message' } }),
      sse({
        type: 'response.output_item.added',
        output_index: 1,
        item: { id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'bash', arguments: '' },
      }),
      sse({ type: 'response.function_call_arguments.delta', item_id: 'fc_1', output_index: 1, delta: '{"command":"echo ok"}' }),
      sse({
        type: 'response.output_item.done',
        output_index: 1,
        item: { id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'bash', arguments: '{"command":"echo ok"}' },
      }),
      sse({
        type: 'response.completed',
        response: {
          status: 'completed',
          usage: {
            input_tokens: 12,
            output_tokens: 7,
            input_tokens_details: { cached_tokens: 3 },
            output_tokens_details: { reasoning_tokens: 2 },
          },
        },
      }),
    ].join('')
  }, captured)

  try {
    const chunks = await collect(
      streamFor({
        provider: provider('openai-responses', mock.baseURL),
        model: 'mock-1',
        system: 'SYS',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [{ name: 'bash', description: 'run', parameters: { type: 'object' } }],
      }),
    )
    const blocks = chunks.filter((chunk) => chunk.type === 'block-end').map((chunk) => chunk.block)
    assert.deepEqual(blocks[0], { type: 'text', text: '你好' })
    assert.deepEqual(blocks[1], {
      type: 'tool-call',
      id: 'call_1',
      name: 'bash',
      arguments: '{"command":"echo ok"}',
    })
    const usage = chunks.find((chunk) => chunk.type === 'usage')
    // Rust contract: input_tokens is the uncached prompt (12 - 3 cached).
    assert.deepEqual(usage?.usage, {
      inputTokens: 9,
      outputTokens: 7,
      cacheReadTokens: 3,
      reasoningTokens: 2,
    })
    const finish = chunks.find((chunk) => chunk.type === 'finish')
    assert.deepEqual(finish?.reason, { kind: 'tool-calls' })

    assert.equal(captured.body.instructions, 'SYS')
    assert.deepEqual(captured.body.tools, [
      { type: 'function', name: 'bash', description: 'run', parameters: { type: 'object' } },
    ])
  } finally {
    await mock.close()
  }
})

test('openai-completions maps text, reasoning, tool calls and cached usage', async () => {
  const captured: Captured = { path: '', body: {} }
  const mock = await startMock((path) => {
    assert.match(path, /\/v1\/chat\/completions$/)
    return [
      sse({ choices: [{ index: 0, delta: { reasoning_content: '先想' } }] }),
      sse({ choices: [{ index: 0, delta: { content: '你好' } }] }),
      sse({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [{ index: 0, id: 'call_1', function: { name: 'bash', arguments: '{"command":' } }],
            },
          },
        ],
      }),
      sse({
        choices: [
          { index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '"ls"}' } }] } },
        ],
      }),
      sse({
        choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        usage: {
          prompt_tokens: 12,
          completion_tokens: 7,
          prompt_tokens_details: { cached_tokens: 3 },
          completion_tokens_details: { reasoning_tokens: 2 },
        },
      }),
      'data: [DONE]\n\n',
    ].join('')
  }, captured)

  try {
    const chunks = await collect(
      streamFor({
        provider: provider('openai-completions', mock.baseURL),
        model: 'mock-1',
        system: 'SYS',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [{ name: 'bash', description: 'run', parameters: { type: 'object' } }],
        reasoningEffort: 'high',
      }),
    )
    const blocks = chunks.filter((chunk) => chunk.type === 'block-end').map((chunk) => chunk.block)
    assert.deepEqual(blocks[0], { type: 'reasoning', text: '先想' })
    assert.deepEqual(blocks[1], { type: 'text', text: '你好' })
    assert.deepEqual(blocks[2], {
      type: 'tool-call',
      id: 'call_1',
      name: 'bash',
      arguments: '{"command":"ls"}',
    })
    const usage = chunks.find((chunk) => chunk.type === 'usage')
    assert.deepEqual(usage?.usage, {
      inputTokens: 9,
      outputTokens: 7,
      cacheReadTokens: 3,
      reasoningTokens: 2,
    })
    assert.deepEqual(chunks.find((chunk) => chunk.type === 'finish')?.reason, {
      kind: 'tool-calls',
    })

    assert.equal(captured.body.reasoning_effort, 'high')
    assert.deepEqual(captured.body.stream_options, { include_usage: true })
  } finally {
    await mock.close()
  }
})

test('openai-completions handles CRLF frames, content parts and thinking fields', async () => {
  const crlf = (payload: unknown) => `data: ${JSON.stringify(payload)}\r\n\r\n`
  const mock = await startMock(() =>
    [
      crlf({ choices: [{ index: 0, delta: { thinking: '推理' } }] }),
      crlf({ choices: [{ index: 0, delta: { content: [{ type: 'text', text: '数组正文' }] } }] }),
      crlf({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      'data: [DONE]\r\n\r\n',
    ].join(''),
  { path: '', body: {} })

  try {
    const chunks = await collect(
      streamFor({
        provider: provider('openai-completions', mock.baseURL),
        model: 'mock-1',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      }),
    )
    const blocks = chunks.filter((chunk) => chunk.type === 'block-end').map((chunk) => chunk.block)
    assert.deepEqual(blocks[0], { type: 'reasoning', text: '推理' })
    assert.deepEqual(blocks[1], { type: 'text', text: '数组正文' })
  } finally {
    await mock.close()
  }
})

test('openai-completions surfaces mid-stream provider errors', async () => {
  const mock = await startMock(() =>
    [sse({ error: { message: 'boom', code: 'bad' } }), 'data: [DONE]\n\n'].join(''),
  { path: '', body: {} })

  try {
    await assert.rejects(
      collect(
        streamFor({
          provider: provider('openai-completions', mock.baseURL),
          model: 'mock-1',
          messages: [{ role: 'user', content: 'hi' }],
          tools: [],
        }),
      ),
      (error: unknown) => error instanceof LlmRequestError && error.code === 'bad',
    )
  } finally {
    await mock.close()
  }
})

test('openai-completions rejects an empty completion', async () => {
  const mock = await startMock(() =>
    [
      sse({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 0 } }),
      'data: [DONE]\n\n',
    ].join(''),
  { path: '', body: {} })

  try {
    await assert.rejects(
      collect(
        streamFor({
          provider: provider('openai-completions', mock.baseURL),
          model: 'mock-1',
          messages: [{ role: 'user', content: 'hi' }],
          tools: [],
        }),
      ),
      (error: unknown) => error instanceof LlmRequestError && error.code === 'EMPTY_RESPONSE',
    )
  } finally {
    await mock.close()
  }
})

test('openai-completions splits inline think tags', async () => {
  const mock = await startMock(() =>
    [
      sse({ choices: [{ index: 0, delta: { content: '思考中' } }] }),
      sse({ choices: [{ index: 0, delta: { content: '\u003c/think\u003e答案' } }] }),
      sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      'data: [DONE]\n\n',
    ].join(''),
  { path: '', body: {} })

  try {
    const chunks = await collect(
      streamFor({
        provider: provider('openai-completions', mock.baseURL, { inlineThinkTags: true }),
        model: 'mock-1',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      }),
    )
    const blocks = chunks.filter((chunk) => chunk.type === 'block-end').map((chunk) => chunk.block)
    assert.deepEqual(blocks[0], { type: 'reasoning', text: '思考中' })
    assert.deepEqual(blocks[1], { type: 'text', text: '答案' })
  } finally {
    await mock.close()
  }
})

test('openai-completions keeps quoted think-tag references in reasoning', async () => {
  const mock = await startMock(() =>
    [
      sse({ choices: [{ index: 0, delta: { content: '思考中 `' } }] }),
      sse({ choices: [{ index: 0, delta: { content: '\u003c/think\u003e` 直接拼在思考内容后' } }] }),
      sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
      'data: [DONE]\n\n',
    ].join(''),
  { path: '', body: {} })

  try {
    const chunks = await collect(
      streamFor({
        provider: provider('openai-completions', mock.baseURL, { inlineThinkTags: true }),
        model: 'mock-1',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      }),
    )
    const blocks = chunks.filter((chunk) => chunk.type === 'block-end').map((chunk) => chunk.block)
    assert.equal(blocks.length, 1)
    assert.equal(blocks[0]?.type, 'reasoning')
    assert.ok(blocks[0]?.text.startsWith('思考中'))
    assert.ok(blocks[0]?.text.endsWith('直接拼在思考内容后'))
    assert.ok(blocks[0]?.text.includes('think'))
  } finally {
    await mock.close()
  }
})

test('anthropic-messages maps content blocks and usage', async () => {
  const captured: Captured = { path: '', body: {} }
  const mock = await startMock((path) => {
    assert.match(path, /\/v1\/messages$/)
    return [
      sse({ type: 'message_start', message: { usage: { input_tokens: 20, cache_read_input_tokens: 5 } } }, 'message_start'),
      sse({ type: 'content_block_start', index: 0, content_block: { type: 'text' } }, 'content_block_start'),
      sse({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '看一下' } }, 'content_block_delta'),
      sse({ type: 'content_block_stop', index: 0 }, 'content_block_stop'),
      sse(
        { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu_1', name: 'read_file' } },
        'content_block_start',
      ),
      sse(
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":"a"}' } },
        'content_block_delta',
      ),
      sse({ type: 'content_block_stop', index: 1 }, 'content_block_stop'),
      sse(
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 9 } },
        'message_delta',
      ),
      sse({ type: 'message_stop' }, 'message_stop'),
    ].join('')
  }, captured)

  try {
    const chunks = await collect(
      streamFor({
        provider: provider('anthropic-messages', mock.baseURL),
        model: 'mock-1',
        system: 'SYS',
        messages: [
          { role: 'user', content: 'hi' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [{ id: 'tu_0', name: 'bash', arguments: '{"command":"ls"}' }],
          },
          { role: 'tool', content: 'a.txt', toolCallId: 'tu_0' },
        ],
        tools: [{ name: 'read_file', description: 'read', parameters: { type: 'object' } }],
      }),
    )
    const blocks = chunks.filter((chunk) => chunk.type === 'block-end').map((chunk) => chunk.block)
    assert.deepEqual(blocks[0], { type: 'text', text: '看一下' })
    assert.deepEqual(blocks[1], {
      type: 'tool-call',
      id: 'tu_1',
      name: 'read_file',
      arguments: '{"path":"a"}',
    })
    const usage = chunks.find((chunk) => chunk.type === 'usage')
    assert.deepEqual(usage?.usage, { inputTokens: 20, outputTokens: 9, cacheReadTokens: 5 })
    const finish = chunks.find((chunk) => chunk.type === 'finish')
    assert.deepEqual(finish?.reason, { kind: 'tool-calls' })

    assert.deepEqual(captured.body.system, [
      { type: 'text', text: 'SYS', cache_control: { type: 'ephemeral' } },
    ])
    assert.equal(captured.body.max_tokens, 8192)
    assert.deepEqual(captured.body.tools, [
      {
        name: 'read_file',
        description: 'read',
        input_schema: { type: 'object' },
        cache_control: { type: 'ephemeral' },
      },
    ])
    const messages = captured.body.messages as { role: string; content: unknown[] }[]
    assert.equal(messages[0]!.role, 'user')
    assert.equal(messages[1]!.role, 'assistant')
    assert.equal(messages[2]!.role, 'user')
    assert.equal((messages[2]!.content[0] as { type: string }).type, 'tool_result')
  } finally {
    await mock.close()
  }
})

test('gemini-generate-content maps thoughts, text, tool calls and usage', async () => {
  const captured: Captured = { path: '', body: {} }
  const mock = await startMock((path) => {
    assert.match(path, /\/models\/mock-1:streamGenerateContent\?alt=sse$/)
    return [
      sse({ candidates: [{ content: { role: 'model', parts: [{ text: '想一下', thought: true }] } }] }),
      sse({
        candidates: [{
          content: {
            role: 'model',
            parts: [{ text: '。', thought: true, thoughtSignature: 'sig-thought' }],
          },
        }],
      }),
      sse({ candidates: [{ content: { role: 'model', parts: [{ text: '你好' }] } }] }),
      sse({
        candidates: [{
          content: {
            role: 'model',
            parts: [{
              functionCall: { id: 'call_1', name: 'read_file', args: { path: 'a' } },
              thoughtSignature: 'sig-call',
            }],
          },
          finishReason: 'STOP',
        }],
        usageMetadata: {
          promptTokenCount: 20,
          candidatesTokenCount: 9,
          cachedContentTokenCount: 5,
          thoughtsTokenCount: 3,
        },
      }),
    ].join('')
  }, captured)

  try {
    const chunks = await collect(
      streamFor({
        provider: provider('gemini-generate-content', mock.baseURL),
        model: 'mock-1',
        system: 'SYS',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [{
          name: 'read_file',
          description: 'read',
          parameters: {
            type: 'object',
            properties: { path: { type: 'string', description: 'p' } },
            required: ['path'],
            additionalProperties: false,
          },
        }],
      }),
    )
    assert.deepEqual(settledBlocks(chunks), [
      {
        type: 'reasoning',
        text: '想一下。',
        replay: {
          protocol: 'gemini-generate-content',
          payload: { text: '想一下。', thought: true, thoughtSignature: 'sig-thought' },
        },
      },
      { type: 'text', text: '你好' },
      {
        type: 'tool-call',
        id: 'call_1',
        name: 'read_file',
        arguments: '{"path":"a"}',
        replay: {
          protocol: 'gemini-generate-content',
          payload: {
            functionCall: { id: 'call_1', name: 'read_file', args: { path: 'a' } },
            thoughtSignature: 'sig-call',
          },
        },
      },
    ])
    assert.deepEqual(chunks.find((chunk) => chunk.type === 'usage')?.usage, {
      inputTokens: 15,
      outputTokens: 9,
      reasoningTokens: 3,
      cacheReadTokens: 5,
    })
    assert.deepEqual(chunks.find((chunk) => chunk.type === 'finish')?.reason, { kind: 'tool-calls' })
    assert.deepEqual(captured.body.systemInstruction, { parts: [{ text: 'SYS' }] })
    assert.deepEqual(captured.body.contents, [{ role: 'user', parts: [{ text: 'hi' }] }])
    assert.deepEqual(captured.body.tools, [{
      functionDeclarations: [{
        name: 'read_file',
        description: 'read',
        parameters: {
          type: 'OBJECT',
          properties: { path: { type: 'STRING', description: 'p' } },
          required: ['path'],
        },
      }],
    }])
  } finally {
    await mock.close()
  }
})

test('gemini-generate-content replays thought and call signatures across a tool step', async () => {
  const protocol = 'gemini-generate-content'
  const thought = { text: '先想', thought: true, thoughtSignature: 'sig-thought' }
  const call = {
    functionCall: { id: 'call_1', name: 'lookup', args: { query: 'x' } },
    thoughtSignature: 'sig-call',
  }
  const { blocks, history, body } = await toolRoundTrip(protocol, [
    sse({
      candidates: [{
        content: { role: 'model', parts: [thought, call] },
        finishReason: 'STOP',
      }],
      usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 },
    }),
  ].join(''))

  assert.deepEqual(blocks, [
    replayBlock(protocol, thought, '先想'),
    {
      type: 'tool-call',
      id: 'call_1',
      name: 'lookup',
      arguments: '{"query":"x"}',
      replay: { protocol, payload: call },
    },
  ])
  assert.equal(history[1]?.reasoningContent, '先想')
  assert.deepEqual(body.contents, [
    { role: 'user', parts: [{ text: 'look it up' }] },
    {
      role: 'model',
      parts: [
        thought,
        { functionCall: { name: 'lookup', args: { query: 'x' }, id: 'call_1' }, thoughtSignature: 'sig-call' },
      ],
    },
    {
      role: 'user',
      parts: [{
        functionResponse: { name: 'lookup', id: 'call_1', response: { result: 'found' } },
      }],
    },
  ])
})

test('gemini-generate-content reports mid-stream provider errors', async () => {
  const mock = await startMock(() => sse({
    error: { code: 400, message: 'bad request', status: 'INVALID_ARGUMENT' },
  }), { path: '', body: {} })
  try {
    await assert.rejects(
      collect(streamFor({
        provider: provider('gemini-generate-content', mock.baseURL),
        model: 'mock-1',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      })),
      (error: unknown) => error instanceof LlmRequestError &&
        error.code === 'INVALID_ARGUMENT' &&
        error.message === 'bad request',
    )
  } finally {
    await mock.close()
  }
})

const anthropicStream = (text = 'ok'): string =>
  [
    sse({ type: 'message_start', message: { usage: { input_tokens: 8 } } }, 'message_start'),
    sse(
      { type: 'content_block_start', index: 0, content_block: { type: 'text' } },
      'content_block_start',
    ),
    sse(
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      'content_block_delta',
    ),
    sse({ type: 'content_block_stop', index: 0 }, 'content_block_stop'),
    sse(
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } },
      'message_delta',
    ),
    sse({ type: 'message_stop' }, 'message_stop'),
  ].join('')

const chatStream = (): string =>
  [
    sse({ choices: [{ index: 0, delta: { content: 'ok' } }] }),
    sse({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
    'data: [DONE]\n\n',
  ].join('')

const geminiStream = (text = 'ok'): string =>
  sse({
    candidates: [{
      content: { role: 'model', parts: [{ text }] },
      finishReason: 'STOP',
    }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 },
  })

const responsesStream = (): string =>
  [
    sse({
      type: 'response.output_item.added',
      output_index: 0,
      item: { id: 'msg_1', type: 'message', role: 'assistant' },
    }),
    sse({ type: 'response.output_text.delta', item_id: 'msg_1', output_index: 0, delta: 'ok' }),
    sse({ type: 'response.output_item.done', output_index: 0, item: { id: 'msg_1', type: 'message' } }),
    sse({
      type: 'response.completed',
      response: { status: 'completed', usage: { input_tokens: 3, output_tokens: 2 } },
    }),
  ].join('')

function settledBlocks(chunks: StreamChunk[]): ContentBlock[] {
  return chunks.filter((chunk) => chunk.type === 'block-end').map((chunk) => chunk.block)
}

const replayBlock = (protocol: string, payload: unknown, text = ''): ContentBlock => ({
  type: 'reasoning', text, replay: { protocol, payload },
})

/** Settle the first stream exactly as the loop does, add its tool result, then send that history. */
async function toolRoundTrip(
  protocol: 'openai-responses' | 'anthropic-messages' | 'gemini-generate-content',
  firstStep: string,
) {
  const captured: Captured = { path: '', body: {} }
  let requests = 0
  const mock = await startMock(() => {
    if (++requests === 1) return firstStep
    return protocol === 'openai-responses'
      ? responsesStream()
      : protocol === 'gemini-generate-content'
        ? geminiStream()
        : anthropicStream()
  }, captured)
  try {
    const request = {
      provider: provider(protocol, mock.baseURL), model: 'mock-1', reasoningEffort: 'low',
      tools: [{ name: 'lookup', description: 'lookup', parameters: { type: 'object' } }],
    }
    const user = { seq: 1, time: 1, type: 'user-message', injected: false, text: 'look it up' } as const
    const chunks = await collect(streamFor({ ...request, messages: deriveHistory([user]) }))
    assert.deepEqual(chunks.find((chunk) => chunk.type === 'finish')?.reason, { kind: 'tool-calls' })
    const blocks = settledBlocks(chunks)
    const call = blocks.find((block) => block.type === 'tool-call')
    assert.ok(call)
    const history = deriveHistory([
      user,
      { seq: 2, time: 2, type: 'assistant-message', turn: 1, step: 1, blocks },
      { seq: 3, time: 3, type: 'tool-result', turn: 1, step: 1, call_id: call.id, content: 'found', is_error: false },
    ])
    await collect(streamFor({ ...request, messages: history }))
    assert.equal(requests, 2)
    return { chunks, blocks, history, body: captured.body }
  } finally {
    await mock.close()
  }
}

const responseItem = (phase: 'added' | 'done', output_index: number, item: unknown) =>
  sse({ type: `response.output_item.${phase}`, output_index, item })

test('openai-responses replays native reasoning items once in source order across a tool step', async () => {
  const protocol = 'openai-responses'
  const opaque = { type: 'reasoning', id: 'rs_opaque', encrypted_content: 'cipher-A', summary: [] }
  const visible = {
    type: 'reasoning', id: 'rs_visible', encrypted_content: 'cipher-B',
    summary: [{ type: 'summary_text', text: 'visible' }], status: 'completed',
  }
  const doneOnly = { type: 'reasoning', id: 'rs_done', encrypted_content: 'cipher-C' }
  const plain = { type: 'reasoning', id: 'rs_plain', summary: [{ type: 'summary_text', text: 'UI only' }] }
  const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'lookup', arguments: '{}' }
  const { chunks, blocks, history, body } = await toolRoundTrip(protocol, [
    responseItem('added', 0, { type: 'reasoning', id: opaque.id }),
    responseItem('added', 1, { type: 'reasoning', id: visible.id }),
    sse({ type: 'response.reasoning_summary_text.delta', output_index: 1, delta: 'vis' }),
    sse({ type: 'response.reasoning_summary_text.delta', item_id: visible.id, delta: 'ible' }),
    // Completion order differs from first appearance. Neither spelling of the delta key opens a sibling.
    responseItem('done', 1, visible),
    responseItem('done', 0, opaque),
    responseItem('done', 2, doneOnly),
    sse({ type: 'response.reasoning_summary_text.delta', output_index: 3, delta: 'UI only' }),
    responseItem('done', 3, plain),
    responseItem('added', 4, { ...call, arguments: '' }),
    responseItem('done', 4, call),
    sse({ type: 'response.completed', response: { status: 'completed' } }),
  ].join(''))

  assert.deepEqual(body.input, [
    { role: 'user', content: [{ type: 'input_text', text: 'look it up' }] },
    opaque, visible, doneOnly,
    { type: 'function_call', call_id: 'call_1', name: 'lookup', arguments: '{}' },
    { type: 'function_call_output', call_id: 'call_1', output: 'found' },
  ])
  assert.deepEqual(blocks, [
    replayBlock(protocol, opaque), replayBlock(protocol, visible, 'visible'), replayBlock(protocol, doneOnly),
    { type: 'reasoning', text: 'UI only' },
    { type: 'tool-call', id: 'call_1', name: 'lookup', arguments: '{}' },
  ])
  assert.deepEqual(chunks.filter((chunk) => chunk.type === 'reasoning-delta').map((c) => [c.index, c.text]),
    [[1, 'vis'], [1, 'ible'], [3, 'UI only']])
  assert.equal(history[1]?.reasoningContent, 'visibleUI only')
  assert.deepEqual(body.include, ['reasoning.encrypted_content'])
  assert.equal(body.store, false)
  assert.deepEqual(body.reasoning, { effort: 'low' })
})

test('openai-responses accepts a done-only native reasoning item without fabricating visible text', async () => {
  const item = { type: 'reasoning', id: 'rs_only', encrypted_content: 'cipher', summary: [] }
  const mock = await startMock(() => responseItem('done', 0, item) +
    sse({ type: 'response.completed', response: { status: 'completed' } }), { path: '', body: {} })
  try {
    const chunks = await collect(streamFor({
      provider: provider('openai-responses', mock.baseURL), model: 'mock-1',
      messages: [{ role: 'user', content: 'hi' }], tools: [],
    }))
    assert.deepEqual(chunks, [
      { type: 'block-start', index: 0, block_type: 'reasoning' },
      { type: 'block-end', index: 0, block: replayBlock('openai-responses', item) },
      { type: 'finish', reason: { kind: 'stop' } },
    ])
  } finally {
    await mock.close()
  }
})

test('anthropic-messages replays signed and redacted native reasoning blocks once across a tool step', async () => {
  const protocol = 'anthropic-messages'
  const signedA = { type: 'thinking', thinking: 'first pass', signature: 'sig-A' }
  const signedB = { type: 'thinking', thinking: 'second', signature: 'sig-B' }
  const redactedA = { type: 'redacted_thinking', data: 'opaque-A' }
  const redactedB = { type: 'redacted_thinking', data: 'opaque-B' }
  const event = (type: string, fields = {}) => sse({ type, ...fields }, type)
  const start = (index: number, content_block: unknown) => event('content_block_start', { index, content_block })
  const delta = (index: number, delta: unknown) => event('content_block_delta', { index, delta })
  const stop = (index: number) => event('content_block_stop', { index })
  const { blocks, history, body } = await toolRoundTrip(protocol, [
    event('message_start', { message: { usage: { input_tokens: 8 } } }),
    start(0, { type: 'thinking', thinking: 'first ', signature: '' }),
    delta(0, { type: 'thinking_delta', thinking: 'pass' }),
    delta(0, { type: 'signature_delta', signature: 'sig-' }), delta(0, { type: 'signature_delta', signature: 'A' }), stop(0),
    start(1, redactedA), stop(1),
    start(2, { type: 'thinking', thinking: '' }), delta(2, { type: 'thinking_delta', thinking: 'second' }),
    delta(2, { type: 'signature_delta', signature: 'sig-B' }), stop(2),
    start(3, redactedB), stop(3),
    start(4, { type: 'tool_use', id: 'call_1', name: 'lookup', input: {} }),
    delta(4, { type: 'input_json_delta', partial_json: '{}' }), stop(4),
    event('message_delta', { delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 8 } }), event('message_stop'),
  ].join(''))

  const cache_control = { type: 'ephemeral' }
  assert.deepEqual(body.messages, [
    { role: 'user', content: [{ type: 'text', text: 'look it up' }] },
    { role: 'assistant', content: [signedA, redactedA, signedB, redactedB,
      { type: 'tool_use', id: 'call_1', name: 'lookup', input: {}, cache_control }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'found', cache_control }] },
  ])
  assert.deepEqual(blocks, [
    replayBlock(protocol, signedA, 'first pass'), replayBlock(protocol, redactedA),
    replayBlock(protocol, signedB, 'second'), replayBlock(protocol, redactedB),
    { type: 'tool-call', id: 'call_1', name: 'lookup', arguments: '{}' },
  ])
  assert.equal(history[1]?.reasoningContent, 'first passsecond')
  assert.deepEqual(body.thinking, { type: 'enabled', budget_tokens: 4096 })
})

test('native reasoning replay filters foreign and unencrypted history without changing Completions opt-in', async () => {
  const responses = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'cipher' }
  const signed = { type: 'thinking', thinking: 'visible', signature: 'sig' }
  const redacted = { type: 'redacted_thinking', data: 'opaque' }
  const messages: ChatMessage[] = [
    { role: 'user', content: 'start' },
    { role: 'assistant', content: '', reasoningContent: 'visible', reasoningReplay: [
      { protocol: 'openai-responses', payload: responses },
      { protocol: 'openai-responses', payload: { ...responses, id: 'empty', encrypted_content: '' } },
      { protocol: 'openai-responses', payload: { type: 'reasoning', id: 'missing', summary: [] } },
      { protocol: 'anthropic-messages', payload: signed },
      { protocol: 'anthropic-messages', payload: redacted },
      // A payload shaped like a native item still must not cross a protocol boundary.
      { protocol: 'anthropic-messages', payload: { ...responses, id: 'foreign' } },
      { protocol: 'openai-responses', payload: { ...signed, signature: 'foreign' } },
    ] },
    { role: 'user', content: 'continue' },
  ]
  const captured: Captured = { path: '', body: {} }
  const mock = await startMock((path) => path.endsWith('/responses') ? responsesStream()
    : path.endsWith('/messages') ? anthropicStream() : chatStream(), captured)
  try {
    const request = { model: 'mock-1', messages, tools: [], reasoningEffort: 'medium' }
    await collect(streamFor({ ...request, provider: provider('openai-responses', mock.baseURL) }))
    assert.deepEqual((captured.body.input as Record<string, unknown>[]).filter((part) => part.role !== 'user'), [responses])
    await collect(streamFor({ ...request, provider: provider('anthropic-messages', mock.baseURL) }))
    // An assistant containing only replay blocks is still a cache candidate; neither block may be decorated.
    assert.deepEqual((captured.body.messages as { content: unknown[] }[])[1]?.content, [signed, redacted])
    for (const replayReasoning of [false, true]) {
      await collect(streamFor({ ...request, provider: provider('openai-completions', mock.baseURL, { replayReasoning }) }))
      assert.deepEqual((captured.body.messages as unknown[])[1], {
        role: 'assistant', content: null, ...(replayReasoning ? { reasoning_content: 'visible' } : {}),
      })
      assert.equal(captured.body.reasoning_effort, 'medium')
    }
  } finally {
    await mock.close()
  }
})

test('anthropic-messages spends breakpoints on head anchors and the message tail', async () => {
  const captured: Captured = { path: '', body: {} }
  const mock = await startMock(() => anthropicStream(), captured)
  try {
    await collect(
      streamFor({
        provider: provider('anthropic-messages', mock.baseURL),
        model: 'mock-1',
        system: 'SYS',
        messages: [
          { role: 'user', content: '先看仓库', cache: { conversationalUser: true } },
          {
            role: 'assistant',
            content: '我看一下',
            reasoningReplay: [
              {
                protocol: 'anthropic-messages',
                payload: { type: 'thinking', thinking: '想', signature: 'sig' },
              },
            ],
            toolCalls: [{ id: 'tu_1', name: 'bash', arguments: '{}' }],
          },
          { role: 'tool', content: 'a.txt', toolCallId: 'tu_1' },
          { role: 'user', content: '继续', cache: { conversationalUser: true } },
        ],
        tools: [
          { name: 'bash', description: 'run', parameters: { type: 'object' } },
          { name: 'read_file', description: 'read', parameters: { type: 'object' } },
        ],
      }),
    )
  } finally {
    await mock.close()
  }

  const body = captured.body
  assert.deepEqual(body.system, [
    { type: 'text', text: 'SYS', cache_control: { type: 'ephemeral' } },
  ])
  const tools = body.tools as Record<string, unknown>[]
  assert.equal(tools[0]?.cache_control, undefined)
  assert.deepEqual(tools[1]?.cache_control, { type: 'ephemeral' })

  const messages = body.messages as { role: string; content: Record<string, unknown>[] }[]
  assert.equal(messages.length, 3)
  // Reasoning blocks never carry a breakpoint; the tool_use behind it does.
  assert.equal(messages[1]?.content[0]?.type, 'thinking')
  assert.equal(messages[1]?.content[0]?.cache_control, undefined)
  assert.deepEqual(messages[1]?.content.at(-1), {
    type: 'tool_use',
    id: 'tu_1',
    name: 'bash',
    input: {},
    cache_control: { type: 'ephemeral' },
  })
  // The tool result and the next real user turn merge; the turn keeps the flag,
  // so the tail breakpoint lands on the user's text block.
  const tail = messages[2]!
  assert.equal(tail.content[0]?.type, 'tool_result')
  assert.deepEqual(tail.content.at(-1), {
    type: 'text',
    text: '继续',
    cache_control: { type: 'ephemeral' },
  })

  const markCount = (blocks: Record<string, unknown>[]): number =>
    blocks.filter((block) => block.cache_control !== undefined).length
  const breakpoints =
    markCount(body.system as Record<string, unknown>[]) +
    markCount(tools) +
    messages.reduce((count, message) => count + markCount(message.content), 0)
  assert.ok(breakpoints <= 4, `breakpoints ${breakpoints} exceed the limit`)
})

test('anthropic-messages requests the long cache tier and its beta header', async () => {
  const captured: Captured = { path: '', body: {} }
  const mock = await startMock(() => anthropicStream(), captured)
  const betaOf = (headers: http.IncomingHttpHeaders | undefined): string => {
    const beta = headers?.['anthropic-beta']
    return Array.isArray(beta) ? beta.join(',') : (beta ?? '')
  }
  try {
    await collect(
      streamFor({
        provider: provider('anthropic-messages', mock.baseURL, {
          longCache: true,
          headers: { 'anthropic-beta': 'prompt-tools-2025-04-02' },
        }),
        model: 'mock-1',
        system: 'SYS',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [{ name: 'bash', description: 'run', parameters: { type: 'object' } }],
      }),
    )
    assert.deepEqual(
      (captured.body.system as { cache_control?: unknown }[])[0]?.cache_control,
      { type: 'ephemeral', ttl: '1h' },
    )
    const beta = betaOf(captured.headers)
    assert.match(beta, /prompt-tools-2025-04-02/)
    assert.match(beta, /extended-cache-ttl-2025-04-11/)

    // A caller that already opted in must not get the token twice.
    await collect(
      streamFor({
        provider: provider('anthropic-messages', mock.baseURL, {
          longCache: true,
          headers: { 'Anthropic-Beta': 'extended-cache-ttl-2025-04-11' },
        }),
        model: 'mock-1',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      }),
    )
    const merged = betaOf(captured.headers)
    assert.equal(merged.split('extended-cache-ttl-2025-04-11').length - 1, 1)
  } finally {
    await mock.close()
  }
})

test('normalizePromptCacheKey trims short keys and digests long ones', () => {
  assert.equal(normalizePromptCacheKey('   '), undefined)
  assert.equal(normalizePromptCacheKey('  session-1 '), 'session-1')
  assert.equal(normalizePromptCacheKey('a'.repeat(64)), 'a'.repeat(64))
  const long = `session-${'x'.repeat(60)}`
  assert.equal(normalizePromptCacheKey(long), 'pc_ef2786600162b04e')
  assert.equal(
    normalizePromptCacheKey(`  ${long}y  `),
    normalizePromptCacheKey(`${long}y`),
  )
})

test('applyAnthropicMessageCaching spaces historical checkpoints 15 user turns apart', () => {
  const messages: { role: string; content: Record<string, unknown>[] }[] = []
  const metas: WireCacheMeta[] = []
  for (let turn = 0; turn < 45; turn += 1) {
    messages.push({ role: 'user', content: [{ type: 'text', text: `u${turn}` }] })
    metas.push({ perCall: false, conversationalUser: true })
    messages.push({ role: 'assistant', content: [{ type: 'text', text: `a${turn}` }] })
    metas.push({ perCall: false, conversationalUser: false })
  }
  // A rebuilt tail bounds the reusable prefix; it is never an anchor itself.
  messages.push({ role: 'assistant', content: [{ type: 'text', text: 'per-call' }] })
  metas.push({ perCall: true, conversationalUser: false })

  applyAnthropicMessageCaching(messages, metas, 0, { type: 'ephemeral' })

  const marked = messages.flatMap((message, index) =>
    message.content.some((block) => block.cache_control !== undefined) ? [index] : [],
  )
  assert.deepEqual(marked, [28, 58, 88, 89])
})

test('openai-completions sends a normalized prompt_cache_key', async () => {
  const captured: Captured = { path: '', body: {} }
  const mock = await startMock(() => chatStream(), captured)
  const longKey = `session-${'x'.repeat(60)}`
  const send = async (
    baseURL: string,
    cacheKey: string | undefined,
    options: Partial<ProviderConfig> = {},
  ): Promise<void> => {
    await collect(
      streamFor({
        provider: provider('openai-completions', baseURL, options),
        model: 'mock-1',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
        ...(cacheKey === undefined ? {} : { cacheKey }),
      }),
    )
  }
  try {
    await send(mock.baseURL, longKey)
    assert.equal(captured.body.prompt_cache_key, 'pc_ef2786600162b04e')
    assert.equal(captured.body.prompt_cache_retention, undefined)

    await send(mock.baseURL, '  session-1  ')
    assert.equal(captured.body.prompt_cache_key, 'session-1')

    await send(mock.baseURL, 'session-1', { supportsPromptCacheKey: false })
    assert.equal('prompt_cache_key' in captured.body, false)

    await send(mock.baseURL, 'session-1', { longCache: true })
    assert.equal(captured.body.prompt_cache_key, 'session-1')
    assert.equal(captured.body.prompt_cache_retention, '24h')
  } finally {
    await mock.close()
  }
})

test('openai-responses sends a normalized prompt_cache_key', async () => {
  const captured: Captured = { path: '', body: {} }
  const mock = await startMock(() => responsesStream(), captured)
  const longKey = `session-${'x'.repeat(60)}`
  const send = async (
    baseURL: string,
    cacheKey: string | undefined,
    options: Partial<ProviderConfig> = {},
  ): Promise<void> => {
    await collect(
      streamFor({
        provider: provider('openai-responses', baseURL, options),
        model: 'mock-1',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
        ...(cacheKey === undefined ? {} : { cacheKey }),
      }),
    )
  }
  try {
    await send(mock.baseURL, longKey)
    assert.equal(captured.body.prompt_cache_key, 'pc_ef2786600162b04e')
    assert.equal(captured.body.prompt_cache_retention, undefined)

    await send(mock.baseURL, 'session-1', { supportsPromptCacheKey: false })
    assert.equal('prompt_cache_key' in captured.body, false)

    await send(mock.baseURL, 'session-1', { longCache: true })
    assert.equal(captured.body.prompt_cache_key, 'session-1')
    assert.equal(captured.body.prompt_cache_retention, '24h')
  } finally {
    await mock.close()
  }
})

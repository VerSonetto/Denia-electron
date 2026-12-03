// Gemini Generate Content adapter (`/v1beta/models/{model}:streamGenerateContent`).
//
// The REST endpoint speaks SSE with the same GenerateContentResponse object
// repeated per frame; this adapter owns HTTP + SSE framing so the shared chunk
// vocabulary stays identical to the SDK-backed protocols.
//
// Gemini differs from the OpenAI/Anthropic shapes in three places that matter
// here: roles are `user`/`model`, tool results are `functionResponse` parts on
// a user turn (matched by call id + name), and thinking parts carry a
// `thoughtSignature` that must be replayed verbatim for Gemini 3 tool calls.

import { resolveApiKey, type ProviderConfig } from '../config.ts'
import type {
  ChatMessage,
  FinishReason,
  StreamChunk,
  TokenUsage,
  ToolSchema,
} from '../core/wire.ts'
import { isRecord } from './normalize.ts'
import { StreamAssembler } from './stream-assembler.ts'
import { parseRetryAfter } from './client.ts'
import { LlmRequestError, type GenerateRequest } from './types.ts'

export const GEMINI_PROTOCOL = 'gemini-generate-content'

const DEFAULT_API_VERSION = 'v1beta'

interface GeminiPart {
  text?: string
  thought?: boolean
  thoughtSignature?: string
  functionCall?: Record<string, unknown>
  functionResponse?: Record<string, unknown>
  inlineData?: { mimeType?: string; data?: string }
}

interface GeminiContent {
  role?: string
  parts: GeminiPart[]
}

interface GeminiCandidate {
  content?: GeminiContent
  finishReason?: string
  index?: number
}

interface GeminiResponse {
  candidates?: GeminiCandidate[]
  usageMetadata?: {
    promptTokenCount?: number
    candidatesTokenCount?: number
    cachedContentTokenCount?: number
    thoughtsTokenCount?: number
  }
  promptFeedback?: { blockReason?: string; blockReasonMessage?: string }
  error?: { code?: number; message?: string; status?: string }
}

interface GeminiBody {
  contents: GeminiContent[]
  systemInstruction?: { parts: GeminiPart[] }
  tools?: { functionDeclarations: Record<string, unknown>[] }[]
  generationConfig?: Record<string, unknown>
}

/** Keep the version suffix the caller configured; add `/v1beta` when absent. */
export function geminiBaseURL(baseURL: string): string {
  const trimmed = baseURL.replace(/\/+$/, '')
  return /\/v1(?:alpha|beta)?\d*$/.test(trimmed) ? trimmed : `${trimmed}/${DEFAULT_API_VERSION}`
}

/** Model resource name without the `models/` prefix. Tuned model paths keep their slash. */
export function geminiModelID(model: string): string {
  return model.replace(/^models\//, '')
}

function endpointOf(provider: ProviderConfig, model: string): string {
  const resource = geminiModelID(model)
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  // Base models live under `models/`; tuned/registered resources already carry
  // their collection (e.g. `tunedModels/...`) and must not be prefixed again.
  const path = resource.includes('/') ? resource : `models/${resource}`
  return `${geminiBaseURL(provider.baseURL)}/${path}:streamGenerateContent?alt=sse`
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function headersOf(provider: ProviderConfig): Record<string, string> {
  const headers: Record<string, string> = {
    accept: 'text/event-stream',
    'content-type': 'application/json',
    ...(provider.headers ?? {}),
  }
  const key = resolveApiKey(provider)
  const hasKeyHeader = Object.keys(headers)
    .some((name) => name.toLowerCase() === 'x-goog-api-key')
  if (key !== undefined && !hasKeyHeader) headers['x-goog-api-key'] = key
  return headers
}

function parseToolArguments(argumentsText: string): unknown {
  try {
    const parsed = JSON.parse(argumentsText) as unknown
    return isRecord(parsed) || Array.isArray(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function toolArguments(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value ?? {})
  } catch {
    return '{}'
  }
}

/**
 * Replay payloads are either one Part or `{ parts: Part[] }`. Both shapes are
 * accepted so a future adapter can batch native items without a flag day.
 */
function nativePartsOf(payload: unknown): GeminiPart[] {
  if (!isRecord(payload)) return []
  if (Array.isArray(payload.parts)) {
    return payload.parts.filter((part): part is GeminiPart => isRecord(part))
  }
  if ('text' in payload || 'functionCall' in payload || 'thoughtSignature' in payload) {
    return [payload as GeminiPart]
  }
  return []
}

interface EncodedMessages {
  contents: GeminiContent[]
  systemInstruction?: { parts: GeminiPart[] }
}

function mergeContent(contents: GeminiContent[], role: 'user' | 'model', parts: GeminiPart[]): void {
  if (parts.length === 0) return
  const last = contents[contents.length - 1]
  if (last && last.role === role) {
    last.parts.push(...parts)
    return
  }
  contents.push({ role, parts })
}

function toGeminiMessages(
  system: string | undefined,
  messages: ChatMessage[],
): EncodedMessages {
  const systemTexts: string[] = []
  if (system !== undefined && system.length > 0) systemTexts.push(system)
  const toolNames = new Map<string, string>()
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    for (const call of message.toolCalls ?? []) toolNames.set(call.id, call.name)
  }

  const contents: GeminiContent[] = []
  for (const message of messages) {
    if (message.role === 'system') {
      if (message.content) systemTexts.push(message.content)
      continue
    }
    if (message.role === 'user') {
      const parts: GeminiPart[] = []
      if (message.parts && message.parts.length > 0) {
        for (const part of message.parts) {
          if (part.type === 'text') {
            if (part.text) parts.push({ text: part.text })
          } else {
            parts.push({ inlineData: { mimeType: part.image.mime, data: part.image.data } })
          }
        }
      } else {
        if (message.content) parts.push({ text: message.content })
        for (const image of message.images ?? []) {
          parts.push({ inlineData: { mimeType: image.mime, data: image.data } })
        }
      }
      mergeContent(contents, 'user', parts)
      continue
    }
    if (message.role === 'assistant') {
      const parts: GeminiPart[] = []
      const signaturesByID = new Map<string, string>()
      const signaturesByName = new Map<string, string[]>()
      for (const replay of message.reasoningReplay ?? []) {
        if (replay.protocol !== GEMINI_PROTOCOL) continue
        for (const part of nativePartsOf(replay.payload)) {
          const signature = str(part.thoughtSignature)
          if (isRecord(part.functionCall)) {
            const id = str(part.functionCall.id)
            const name = str(part.functionCall.name)
            if (signature !== undefined) {
              if (id !== undefined) signaturesByID.set(id, signature)
              if (name !== undefined) {
                const queue = signaturesByName.get(name) ?? []
                queue.push(signature)
                signaturesByName.set(name, queue)
              }
            }
            continue
          }
          // Only signed thought parts are replayed. Plain model text is
          // reconstructed from `content`, and unsigned summaries would just
          // be billed again without contributing provider state.
          const thoughtText = str(part.text)
          if (part.thought === true && signature !== undefined && thoughtText !== undefined) {
            parts.push({ text: thoughtText, thought: true, thoughtSignature: signature })
          }
        }
      }
      if (message.content) parts.push({ text: message.content })
      for (const call of message.toolCalls ?? []) {
        const functionCall: Record<string, unknown> = {
          name: call.name,
          args: parseToolArguments(call.arguments),
        }
        if (call.id) functionCall.id = call.id
        const signature =
          signaturesByID.get(call.id) ?? signaturesByName.get(call.name)?.shift()
        parts.push({
          functionCall,
          ...(signature === undefined ? {} : { thoughtSignature: signature }),
        })
      }
      mergeContent(contents, 'model', parts)
      continue
    }
    // A tool result must be a functionResponse immediately after the model
    // turn that requested it; consecutive results merge into one user turn.
    const name = message.toolCallId === undefined
      ? undefined
      : toolNames.get(message.toolCallId)
    mergeContent(contents, 'user', [
      {
        functionResponse: {
          // Gemini requires a name; a result whose call was trimmed out of the
          // window is already degraded, but must not fail the whole request.
          name: name ?? 'unknown_tool',
          ...(message.toolCallId === undefined ? {} : { id: message.toolCallId }),
          response: { result: message.content },
        },
      },
    ])
  }
  return {
    contents,
    ...(systemTexts.length === 0
      ? {}
      : { systemInstruction: { parts: systemTexts.map((text) => ({ text })) } }),
  }
}

const GEMINI_SCHEMA_KEYS: Record<string, true> = {
  type: true,
  format: true,
  title: true,
  description: true,
  nullable: true,
  enum: true,
  items: true,
  properties: true,
  required: true,
  minItems: true,
  maxItems: true,
  minimum: true,
  maximum: true,
  minLength: true,
  maxLength: true,
  pattern: true,
  anyOf: true,
  propertyOrdering: true,
  default: true,
  example: true,
}

const GEMINI_TYPES: Record<string, string> = {
  object: 'OBJECT',
  string: 'STRING',
  number: 'NUMBER',
  integer: 'INTEGER',
  boolean: 'BOOLEAN',
  array: 'ARRAY',
  null: 'NULL',
}

function schemaType(value: unknown): { type?: string; nullable?: boolean } {
  if (typeof value === 'string') {
    return { type: GEMINI_TYPES[value.toLowerCase()] ?? value.toUpperCase() }
  }
  if (!Array.isArray(value)) return {}
  let nullable = false
  let type: string | undefined
  for (const entry of value) {
    if (entry === 'null') {
      nullable = true
      continue
    }
    if (typeof entry === 'string' && type === undefined) {
      type = GEMINI_TYPES[entry.toLowerCase()] ?? entry.toUpperCase()
    }
  }
  return { ...(type === undefined ? {} : { type }), ...(nullable ? { nullable: true } : {}) }
}

/**
 * Gemini accepts a strict OpenAPI subset, while Denia's tools carry JSON
 * Schema. Convert keywords recursively and drop the unsupported ones instead
 * of letting a strict endpoint reject the whole request.
 */
function toGeminiSchema(raw: unknown, depth = 0): Record<string, unknown> | undefined {
  if (!isRecord(raw) || depth > 16) return undefined
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (GEMINI_SCHEMA_KEYS[key] !== true) continue
    switch (key) {
      case 'type': {
        const mapped = schemaType(value)
        if (mapped.type !== undefined) out.type = mapped.type
        if (mapped.nullable === true) out.nullable = true
        break
      }
      case 'properties': {
        if (!isRecord(value)) break
        const properties: Record<string, unknown> = {}
        for (const [name, property] of Object.entries(value)) {
          const converted = toGeminiSchema(property, depth + 1)
          if (converted !== undefined) properties[name] = converted
        }
        out.properties = properties
        break
      }
      case 'items': {
        const converted = toGeminiSchema(value, depth + 1)
        if (converted !== undefined) out.items = converted
        break
      }
      case 'anyOf': {
        if (!Array.isArray(value)) break
        const variants = value
          .map((entry) => toGeminiSchema(entry, depth + 1))
          .filter((entry): entry is Record<string, unknown> => entry !== undefined)
        if (variants.length > 0) out.anyOf = variants
        break
      }
      case 'enum': {
        if (!Array.isArray(value)) break
        out.enum = value.filter((entry) => entry !== null && typeof entry !== 'object')
        break
      }
      case 'required':
      case 'propertyOrdering': {
        if (!Array.isArray(value)) break
        const strings = value.filter((entry): entry is string => typeof entry === 'string')
        if (strings.length > 0) out[key] = strings
        break
      }
      case 'nullable': {
        if (value === true) out.nullable = true
        break
      }
      default: {
        if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
          out[key] = value
        }
        break
      }
    }
  }
  if (out.type === undefined && isRecord(out.properties)) out.type = 'OBJECT'
  return out
}

function toTools(tools: ToolSchema[]): { functionDeclarations: Record<string, unknown>[] }[] | undefined {
  if (tools.length === 0) return undefined
  const declarations = tools.map((tool) => {
    const parameters = toGeminiSchema(tool.parameters) ?? { type: 'OBJECT', properties: {} }
    return {
      name: tool.name,
      description: tool.description,
      parameters,
    }
  })
  return [{ functionDeclarations: declarations }]
}

function thinkingConfig(
  model: string,
  effort: string | undefined,
): Record<string, unknown> | undefined {
  if (effort === undefined) return undefined
  if (effort === 'off') {
    // Gemini 3 cannot disable thinking; omit the config rather than send a
    // field that older/newer models interpret differently.
    return /^gemini-3(?:[.-]|$)/i.test(model) ? undefined : { thinkingBudget: 0 }
  }
  if (/^gemini-3(?:[.-]|$)/i.test(model)) {
    // Gemini 3 Pro exposes only low/high; Flash also accepts medium.
    const pro = /^gemini-3(?:\.\d+)?-pro/i.test(model)
    const level = effort === 'low' ? 'LOW' : effort === 'medium' && !pro ? 'MEDIUM' : 'HIGH'
    return { includeThoughts: true, thinkingLevel: level }
  }
  const budgets: Record<string, number> = {
    low: 1024,
    medium: 4096,
    high: 8192,
    xhigh: 16384,
    max: 24576,
  }
  const budget = budgets[effort]
  return {
    includeThoughts: true,
    ...(budget === undefined ? {} : { thinkingBudget: budget }),
  }
}

function bodyOf(request: GenerateRequest): GeminiBody {
  const { contents, systemInstruction } = toGeminiMessages(request.system, request.messages)
  const body: GeminiBody = { contents }
  if (systemInstruction !== undefined) body.systemInstruction = systemInstruction
  const tools = toTools(request.tools)
  if (tools !== undefined) body.tools = tools
  const config: Record<string, unknown> = {}
  if (request.temperature !== undefined) config.temperature = request.temperature
  if (request.maxTokens !== undefined) config.maxOutputTokens = request.maxTokens
  if (request.stop && request.stop.length > 0) config.stopSequences = request.stop
  const thinking = thinkingConfig(request.model, request.reasoningEffort)
  if (thinking !== undefined) config.thinkingConfig = thinking
  if (Object.keys(config).length > 0) body.generationConfig = config
  return body
}

function requestError(text: string, status: number, headers?: Headers): LlmRequestError {
  const retryAfter = parseRetryAfter(headers?.get('retry-after'))
  const requestId =
    headers?.get('x-request-id') ?? headers?.get('request-id') ?? headers?.get('x-goog-request-id') ?? undefined
  const details = {
    ...(retryAfter !== undefined ? { retryAfterMs: retryAfter } : {}),
    ...(requestId ? { requestId } : {}),
  }
  try {
    const parsed = JSON.parse(text) as unknown
    const error = isRecord(parsed) && isRecord(parsed.error) ? parsed.error : undefined
    const message = error ? str(error.message) : undefined
    const code = error ? str(error.status) : undefined
    if (message !== undefined) {
      return new LlmRequestError(message, code ?? `http-${status}`, status, details)
    }
  } catch {
    // Plain-text error body: keep it verbatim below.
  }
  return new LlmRequestError(
    text.length > 0 ? text : `HTTP ${status}`,
    `http-${status}`,
    status,
    details,
  )
}

async function openStream(request: GenerateRequest): Promise<Response> {
  const { provider, signal } = request
  let response: Response
  try {
    response = await fetch(endpointOf(provider, request.model), {
      method: 'POST',
      headers: headersOf(provider),
      body: JSON.stringify(bodyOf(request)),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new LlmRequestError(
      error instanceof Error ? error.message : String(error),
      'llm-error',
    )
  }
  if (!response.ok) throw requestError(await response.text(), response.status, response.headers)
  if (!response.body) throw new LlmRequestError('stream has no body', 'STREAM_CLOSED')
  return response
}

function* frameOf(frame: string): Generator<Record<string, unknown>> {
  const data: string[] = []
  for (const line of frame.split(/\r\n|\r|\n/)) {
    if (line.startsWith(':')) continue
    if (!line.startsWith('data:')) continue
    data.push(line.slice(5).replace(/^ /, ''))
  }
  if (data.length === 0) return
  const text = data.join('\n')
  if (text === '[DONE]') return
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    throw new LlmRequestError('invalid SSE payload from Gemini', 'STREAM_PARSE')
  }
  if (isRecord(payload)) yield payload
}

async function* readEvents(response: Response): AsyncGenerator<Record<string, unknown>> {
  const body = response.body
  if (!body) throw new LlmRequestError('stream has no body', 'STREAM_CLOSED')
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      for (;;) {
        const boundary = /(?:\r\n|\r|\n){2}/.exec(buffer)
        if (boundary === null) break
        const frame = buffer.slice(0, boundary.index)
        buffer = buffer.slice(boundary.index + boundary[0].length)
        yield* frameOf(frame)
      }
    }
    buffer += decoder.decode()
    if (buffer.trim().length > 0) yield* frameOf(buffer)
  } finally {
    reader.releaseLock()
  }
}

function finishOf(reason: string | undefined, hasToolCalls: boolean): FinishReason | null {
  if (reason === undefined || reason === 'FINISH_REASON_UNSPECIFIED') return null
  switch (reason) {
    case 'STOP':
      return hasToolCalls ? { kind: 'tool-calls' } : { kind: 'stop' }
    case 'MAX_TOKENS':
      return { kind: 'max-tokens' }
    case 'SAFETY':
    case 'RECITATION':
    case 'BLOCKLIST':
    case 'PROHIBITED_CONTENT':
    case 'SPII':
    case 'IMAGE_SAFETY':
    case 'MALFORMED_FUNCTION_CALL':
    case 'UNEXPECTED_TOOL_CALL':
      throw new LlmRequestError(`model stopped: ${reason}`, reason)
    default:
      throw new LlmRequestError(
        `model stopped with unknown reason: ${reason}`,
        reason.toUpperCase(),
      )
  }
}

function usageOf(metadata: GeminiResponse['usageMetadata']): TokenUsage | null {
  if (metadata === undefined) return null
  const prompt = metadata.promptTokenCount ?? 0
  const cached = metadata.cachedContentTokenCount
  const usage: TokenUsage = {
    inputTokens: Math.max(0, prompt - (cached ?? 0)),
    outputTokens: metadata.candidatesTokenCount ?? 0,
  }
  if (cached !== undefined) usage.cacheReadTokens = cached
  if (metadata.thoughtsTokenCount !== undefined) {
    usage.reasoningTokens = metadata.thoughtsTokenCount
  }
  return usage
}

export async function* streamGemini(request: GenerateRequest): AsyncGenerator<StreamChunk> {
  const { signal } = request
  const response = await openStream(request)
  const assembler = new StreamAssembler()
  let finishReason: string | undefined
  let usage: TokenUsage | null = null
  let sawBlock = false
  let blocked: string | undefined

  // Streaming thought summaries arrive as text deltas with `thought: true`;
  // the signature lands on a later part. Group one contiguous thought run into
  // one reasoning block so the UI shows one "thinking" section.
  let thought: { key: string; text: string; signature: string } | null = null
  let thoughtIndex = 0
  let callIndex = 0

  const closeThought = function* (): Generator<StreamChunk> {
    if (thought === null) return
    const current = thought
    thought = null
    if (current.text.length === 0 || current.signature.length === 0) return
    yield* assembler.setReasoningReplay(current.key, GEMINI_PROTOCOL, {
      text: current.text,
      thought: true,
      thoughtSignature: current.signature,
    })
  }

  try {
    for await (const payload of readEvents(response)) {
      const chunk = payload as GeminiResponse
      if (chunk.error) {
        throw new LlmRequestError(
          chunk.error.message ?? 'Gemini 流返回错误',
          chunk.error.status ?? `http-${chunk.error.code ?? 500}`,
          chunk.error.code,
        )
      }
      const reason = chunk.promptFeedback?.blockReason
      if (reason !== undefined) blocked = reason
      const nextUsage = usageOf(chunk.usageMetadata)
      if (nextUsage !== null) usage = nextUsage

      const candidates = chunk.candidates ?? []
      const candidate = candidates.find((entry) => (entry.index ?? 0) === 0) ?? candidates[0]
      if (candidate === undefined) continue
      const parts = candidate.content?.parts ?? []
      for (const part of parts) {
        if (!isRecord(part)) continue
        const signature = str(part.thoughtSignature)
        if (isRecord(part.functionCall)) {
          yield* closeThought()
          const name = str(part.functionCall.name)
          if (name === undefined) {
            throw new LlmRequestError('function call is missing a name', 'MALFORMED_FUNCTION_CALL')
          }
          callIndex += 1
          const id = str(part.functionCall.id) ?? `call_${callIndex}`
          const key = `gemini:call:${id}`
          sawBlock = true
          yield* assembler.toolCallDelta(key, {
            id,
            name,
            arguments: toolArguments(part.functionCall.args),
          })
          if (signature !== undefined) {
            assembler.setToolReplay(key, GEMINI_PROTOCOL, part)
            sawBlock = true
          }
          continue
        }
        const text = str(part.text)
        if (part.thought === true) {
          if (text !== undefined) {
            if (thought === null) {
              thought = { key: `gemini:thought:${thoughtIndex}`, text: '', signature: '' }
              thoughtIndex += 1
            }
            thought.text += text
            sawBlock = true
            yield* assembler.reasoningDelta(text, thought.key)
          }
          if (signature !== undefined) {
            if (thought === null) {
              thought = { key: `gemini:thought:${thoughtIndex}`, text: '', signature: '' }
              thoughtIndex += 1
              sawBlock = true
              yield* assembler.openReasoning(thought.key)
            }
            thought.signature = signature
          }
          continue
        }
        if (text !== undefined) {
          yield* closeThought()
          sawBlock = true
          yield* assembler.textDelta(text)
        }
      }
      const nextReason = str(candidate.finishReason)
      if (nextReason !== undefined) finishReason = nextReason
    }
  } catch (error) {
    if (signal?.aborted) throw error
    if (error instanceof LlmRequestError) throw error
    throw new LlmRequestError(
      error instanceof Error ? error.message : String(error),
      'llm-error',
    )
  }

  yield* closeThought()
  if (blocked !== undefined && !sawBlock) {
    throw new LlmRequestError(`request blocked: ${blocked}`, blocked)
  }
  if (!sawBlock) {
    throw new LlmRequestError('the model produced no output blocks', 'EMPTY_RESPONSE')
  }
  const reason = finishOf(finishReason, assembler.hasToolCalls()) ??
    (assembler.hasToolCalls() ? { kind: 'tool-calls' } : { kind: 'stop' })
  for (const item of assembler.finishChunks()) yield item
  if (usage !== null) yield { type: 'usage', usage }
  yield { type: 'finish', reason }
}

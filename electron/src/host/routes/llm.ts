// Model routes: provider listing, catalog, endpoint discovery and streaming
// chat.
//
// `/api/llm/chat` mirrors the old Rust host's contract: chunk frames carry the
// shared `StreamChunk` vocabulary, and an upstream failure after the response
// has started arrives as one named `error` frame. It serves both the prompt
// optimizer and the settings connectivity probe.

import type { IncomingMessage, ServerResponse } from 'node:http'

import type { AppConfig } from '../../config.ts'
import { findProvider, loadCredentialRefs } from '../../config.ts'
import { errorMessage, isRecord } from '../../core/util.ts'
import type { ChatMessage, ChatRole, Envelope } from '../../core/wire.ts'
import { geminiBaseURL, geminiModelID } from '../../llm/gemini-generate-content.ts'
import { streamFor } from '../../llm/index.ts'
import {
  PROMPT_OPTIMIZE_SYSTEM,
  buildRecentContext,
  cleanOptimizedPrompt,
} from '../../llm/prompt-optimizer.ts'
import { LlmRequestError } from '../../llm/types.ts'
import type { SessionStore } from '../../session/store.ts'
import { HEARTBEAT_MS } from '../events.ts'
import { apiError, json, readJson, sseHeaders, writeSse, writeSseEvent } from '../http.ts'

export interface LlmApiContext {
  home: string
  config: () => AppConfig
  /** Read-only access to session logs for prompt-optimizer context. */
  store: SessionStore
}

/** 模型展示序:名称首字母升序(中文按拼音),同名再按 id 保证稳定。 */
const MODEL_NAME_COLLATOR = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' })

function compareModelNames(
  left: { id: string; name?: string },
  right: { id: string; name?: string },
): number {
  const leftName = left.name?.trim() || left.id
  const rightName = right.name?.trim() || right.id
  return MODEL_NAME_COLLATOR.compare(leftName, rightName) || MODEL_NAME_COLLATOR.compare(left.id, right.id)
}

export async function handleLlmApi(
  ctx: LlmApiContext,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  method: string,
): Promise<boolean> {
  if (pathname === '/api/llm/providers' && method === 'GET') {
    json(res, 200, {
      providers: ctx.config().providers.map((provider) => ({ id: provider.id, name: provider.name })),
      configurable: [],
    })
    return true
  }
  if (pathname === '/api/llm/catalog' && method === 'GET') {
    json(res, 200, {
      routableProviders: ctx.config().providers.map((provider) => provider.id),
      groups: ctx.config().providers.map((provider) => ({
        id: provider.id,
        name: provider.name,
        models: provider.models.map((model) => ({
          id: model.id,
          name: model.name ?? model.id,
          ...(model.description ? { description: model.description } : {}),
          ...(model.contextWindow ?? provider.defaultContextWindow
            ? { contextWindow: model.contextWindow ?? provider.defaultContextWindow }
            : {}),
          ...(model.inputModalities ?? provider.inputModalities
            ? { inputModalities: model.inputModalities ?? provider.inputModalities }
            : {}),
          ...(model.thinkingSupported ? { thinkingSupported: model.thinkingSupported } : {}),
          ...(model.reasoningEfforts?.some((effort) => effort !== 'off')
            ? {
                reasoning: {
                  efforts: model.reasoningEfforts.map((effort) => ({ id: effort, name: effort })),
                  defaultEffort: model.reasoningEfforts[0],
                },
              }
            : {}),
        })).sort(compareModelNames),
      })),
      failures: [],
    })
    return true
  }
  if (pathname === '/api/llm/discover' && method === 'POST') {
    const body = await readJson(req)
    const baseURL = typeof body.baseURL === 'string' ? body.baseURL.trim() : ''
    if (!baseURL) {
      apiError(res, 400, 'llm/bad-base-url', 'baseURL 不能为空')
      return true
    }
    try {
      const headers: Record<string, string> = { accept: 'application/json' }
      if (isRecord(body.headers)) {
        for (const [name, value] of Object.entries(body.headers)) {
          if (typeof value === 'string') headers[name] = value
        }
      }
      const multiKey = Array.isArray(body.keys)
      const candidates = discoverKeyCandidates(ctx.home, body)
      let lastError: unknown = null
      let attempts = 0
      for (const key of candidates) {
        attempts += 1
        try {
          const models =
            body.protocol === 'gemini-generate-content'
              ? await listGeminiModels(baseURL, key, headers)
              : await listOpenAiModels(baseURL, key, headers)
          json(res, 200, { models })
          return true
        } catch (error) {
          // 第一把失败不代表网关不可达:换下一把接着试,最后才报错。
          lastError = error
        }
      }
      const reason = errorMessage(lastError)
      apiError(
        res,
        502,
        'llm/discover-failed',
        multiKey ? `已尝试 ${attempts} 把密钥:${reason}` : reason,
      )
    } catch (error) {
      apiError(res, 502, 'llm/discover-failed', errorMessage(error))
    }
    return true
  }
  if (pathname === '/api/llm/prompt-optimize' && method === 'POST') {
    await handlePromptOptimize(ctx, req, res)
    return true
  }
  if (pathname === '/api/llm/chat' && method === 'POST') {
    await handleChat(ctx, req, res)
    return true
  }
  return false
}

const CHAT_ROLES: ReadonlySet<string> = new Set(['system', 'user', 'assistant', 'tool'])

/**
 * 探测用密钥候选:显式 `keys` 数组优先(空明文条目跳过),否则沿用旧的
 * `apiKey` → `apiKeyEnv` 单把逻辑。旧路径即使没有密钥也返回一项,
 * 让无需鉴权的网关照旧可用。
 */
function discoverKeyCandidates(home: string, body: Record<string, unknown>): string[] {
  if (Array.isArray(body.keys)) {
    const credentials = loadCredentialRefs(home)
    const resolved: string[] = []
    for (const entry of body.keys) {
      if (!isRecord(entry)) continue
      const inline = typeof entry.apiKey === 'string' ? entry.apiKey.trim() : ''
      const ref = typeof entry.apiKeyEnv === 'string' ? entry.apiKeyEnv.trim() : ''
      const key = inline || (ref ? process.env[ref]?.trim() || credentials[ref]?.trim() || '' : '')
      if (key && !resolved.includes(key)) resolved.push(key)
    }
    if (resolved.length > 0) return resolved
  }
  let key = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  if (!key && typeof body.apiKeyEnv === 'string' && body.apiKeyEnv.trim()) {
    const ref = body.apiKeyEnv.trim()
    key = process.env[ref]?.trim() || loadCredentialRefs(home)[ref]?.trim() || ''
  }
  return [key]
}

/** Gemini 原生列表:`{models:[{name:"models/..."}]}`,鉴权走 API-key 头。 */
async function listGeminiModels(
  baseURL: string,
  key: string,
  baseHeaders: Record<string, string>,
) {
  const headers: Record<string, string> = { ...baseHeaders }
  if (key) headers['x-goog-api-key'] = key
  const response = await fetch(`${geminiBaseURL(baseURL)}/models?pageSize=1000`, { headers })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const payload = (await response.json()) as {
    models?: Array<{
      name?: string
      displayName?: string
      description?: string
      supportedGenerationMethods?: string[]
    }>
  }
  return (payload.models ?? [])
    .filter((entry) => (entry.supportedGenerationMethods ?? ['generateContent']).includes('generateContent'))
    .map((entry) => {
      if (typeof entry.name !== 'string') return null
      const id = geminiModelID(entry.name)
      return {
        id,
        name: typeof entry.displayName === 'string' ? entry.displayName : id,
        ...(typeof entry.description === 'string' ? { description: entry.description } : {}),
      }
    })
    .filter((entry): entry is { id: string; name: string; description?: string } => entry !== null)
    .sort(compareModelNames)
}

/** OpenAI 兼容列表:`{data:[{id}]}`,鉴权走 Bearer。 */
async function listOpenAiModels(
  baseURL: string,
  key: string,
  baseHeaders: Record<string, string>,
) {
  const headers: Record<string, string> = { ...baseHeaders }
  if (key) headers.authorization = `Bearer ${key}`
  const response = await fetch(`${baseURL.replace(/\/+$/, '')}/models`, { headers })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const payload = (await response.json()) as { data?: { id?: string }[] }
  return (payload.data ?? [])
    .map((entry) => entry.id)
    .filter((id): id is string => typeof id === 'string')
    .map((id) => ({ id, name: id }))
    .sort(compareModelNames)
}

/** `messages` wins over the single-prompt convenience field, like the Rust host. */
function chatMessagesOf(body: Record<string, unknown>): ChatMessage[] | null {
  if (Array.isArray(body.messages)) {
    const messages: ChatMessage[] = []
    for (const entry of body.messages) {
      if (!isRecord(entry)) continue
      if (typeof entry.role !== 'string' || !CHAT_ROLES.has(entry.role)) continue
      if (typeof entry.content !== 'string') continue
      messages.push({ role: entry.role as ChatRole, content: entry.content })
    }
    if (messages.length > 0) return messages
  }
  if (typeof body.prompt === 'string' && body.prompt.trim() !== '') {
    return [{ role: 'user', content: body.prompt }]
  }
  return null
}

function failureOf(error: unknown): { code: string; message: string; status?: number } {
  if (error instanceof LlmRequestError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.status === undefined ? {} : { status: error.status }),
    }
  }
  return { code: 'chat/failed', message: errorMessage(error) }
}

const MAX_OPTIMIZE_PROMPT_CHARS = 64 * 1024
const MAX_OPTIMIZE_CONTEXT_CHARS = 24_000
const OPTIMIZE_PAGE_EVENTS = 400
const OPTIMIZE_PAGE_TURNS = 6

/** Walk back only as far as six turn heads; mirrors the web console's window. */
function recentSessionEvents(store: SessionStore, sessionId: string): Envelope[] {
  let before: number | undefined
  let collected: Envelope[] = []
  for (let page = 0; page < 4; page += 1) {
    const data = store.readPage(sessionId, before, OPTIMIZE_PAGE_EVENTS)
    if (!data || data.events.length === 0) break
    collected = [...data.events, ...collected]
    const turns = collected.reduce(
      (count, event) => (event.type === 'turn-start' ? count + 1 : count),
      0,
    )
    if (turns >= OPTIMIZE_PAGE_TURNS || !data.hasMoreBefore) break
    before = data.events[0]?.seq
  }
  return collected
}

/**
 * Rewrite a composer draft with the session's current model.
 *
 * Native clients use this instead of reimplementing the optimizer prompt.
 * The response is a single JSON object because the composer wants the final
 * text, not token-by-token rendering; aborting the HTTP request still stops
 * the upstream stream.
 */
async function handlePromptOptimize(
  ctx: LlmApiContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readJson(req)
  const prompt = typeof body.prompt === 'string' ? body.prompt : ''
  if (prompt.trim() === '') {
    apiError(res, 400, 'optimize/empty', '请输入要优化的提示词')
    return
  }
  if (Array.from(prompt).length > MAX_OPTIMIZE_PROMPT_CHARS) {
    apiError(res, 400, 'optimize/too-long', '提示词过长，无法优化')
    return
  }
  const providerId = typeof body.provider === 'string' ? body.provider.trim() : ''
  const modelId = typeof body.model === 'string' ? body.model.trim() : ''
  if (!providerId || !modelId) {
    apiError(res, 400, 'chat/incomplete', 'provider 与 model 不能为空')
    return
  }
  const provider = findProvider(ctx.config(), providerId)
  if (!provider) {
    apiError(res, 400, 'chat/unknown-provider', `未知的模型提供商:${providerId}`)
    return
  }
  const model = provider.models.find((entry) => entry.id === modelId)
  if (!model && provider.models.length > 0) {
    apiError(res, 400, 'chat/unknown-model', `模型 ${modelId} 不在 ${provider.name} 的模型列表中`)
    return
  }
  const reasoningEffort =
    typeof body.reasoningEffort === 'string' && body.reasoningEffort.trim() !== ''
      ? body.reasoningEffort.trim()
      : undefined
  if (
    reasoningEffort &&
    model?.reasoningEfforts &&
    model.reasoningEfforts.length > 0 &&
    !model.reasoningEfforts.includes(reasoningEffort)
  ) {
    apiError(
      res,
      400,
      'chat/unsupported-reasoning-effort',
      `模型 ${modelId} 不支持推理强度 ${reasoningEffort}`,
    )
    return
  }

  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  let recentContext: string | undefined
  if (sessionId !== '') {
    try {
      const events = recentSessionEvents(ctx.store, sessionId)
      const built = buildRecentContext(events)
      if (built.trim() !== '') {
        recentContext = built.length > MAX_OPTIMIZE_CONTEXT_CHARS
          ? built.slice(built.length - MAX_OPTIMIZE_CONTEXT_CHARS)
          : built
      }
    } catch {
      /* history is optional; a malformed log must not block optimization */
    }
  }

  const controller = new AbortController()
  const onClose = (): void => {
    if (!res.writableEnded) controller.abort()
  }
  res.on('close', onClose)
  let text = ''
  try {
    for await (const chunk of streamFor({
      provider,
      model: modelId,
      messages: [{
        role: 'user',
        content: JSON.stringify({
          draft: prompt,
          ...(recentContext === undefined ? {} : { recentContext }),
        }),
      }],
      tools: [],
      signal: controller.signal,
      system: PROMPT_OPTIMIZE_SYSTEM,
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
    })) {
      if (chunk.type === 'text-delta') text += chunk.text
    }
    if (controller.signal.aborted || res.destroyed) return
    const cleaned = cleanOptimizedPrompt(text, prompt)
    if (cleaned.trim() === '') {
      apiError(res, 502, 'optimize/empty-result', '优化结果为空，请重试')
      return
    }
    json(res, 200, { prompt: cleaned })
  } catch (error) {
    if (!controller.signal.aborted && !res.writableEnded && !res.destroyed) {
      const failure = failureOf(error)
      apiError(res, failure.status ?? 502, failure.code, failure.message)
    }
  } finally {
    res.off('close', onClose)
  }
}

async function handleChat(
  ctx: LlmApiContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readJson(req)
  const providerId = typeof body.provider === 'string' ? body.provider.trim() : ''
  const modelId = typeof body.model === 'string' ? body.model.trim() : ''
  if (!providerId || !modelId) {
    apiError(res, 400, 'chat/incomplete', 'provider 与 model 不能为空')
    return
  }
  const provider = findProvider(ctx.config(), providerId)
  if (!provider) {
    apiError(res, 400, 'chat/unknown-provider', `未知的模型提供商:${providerId}`)
    return
  }
  const model = provider.models.find((entry) => entry.id === modelId)
  if (!model && provider.models.length > 0) {
    apiError(res, 400, 'chat/unknown-model', `模型 ${modelId} 不在 ${provider.name} 的模型列表中`)
    return
  }
  const reasoningEffort =
    typeof body.reasoningEffort === 'string' && body.reasoningEffort.trim() !== ''
      ? body.reasoningEffort.trim()
      : undefined
  if (
    reasoningEffort &&
    model?.reasoningEfforts &&
    model.reasoningEfforts.length > 0 &&
    !model.reasoningEfforts.includes(reasoningEffort)
  ) {
    apiError(
      res,
      400,
      'chat/unsupported-reasoning-effort',
      `模型 ${modelId} 不支持推理强度 ${reasoningEffort}`,
    )
    return
  }
  const messages = chatMessagesOf(body)
  if (!messages) {
    apiError(res, 400, 'chat/empty', '需要 prompt 或非空的 messages 数组')
    return
  }
  const system = typeof body.system === 'string' && body.system !== '' ? body.system : undefined
  const temperature =
    typeof body.temperature === 'number' && Number.isFinite(body.temperature)
      ? body.temperature
      : undefined
  const rawMaxTokens = body.max_tokens ?? body.maxTokens
  const maxTokens =
    typeof rawMaxTokens === 'number' && Number.isFinite(rawMaxTokens) && rawMaxTokens > 0
      ? Math.floor(rawMaxTokens)
      : undefined

  // 客户端取消(优化撤销 / 探测超时)必须停掉上游流,不能让它继续计费。
  const controller = new AbortController()
  const onClose = (): void => {
    if (!res.writableEnded) controller.abort()
  }
  res.on('close', onClose)
  res.writeHead(200, sseHeaders())
  const heartbeat = setInterval(() => writeSse(res, { type: 'hb' }), HEARTBEAT_MS)
  heartbeat.unref?.()
  try {
    for await (const chunk of streamFor({
      provider,
      model: modelId,
      messages,
      tools: [],
      signal: controller.signal,
      ...(system === undefined ? {} : { system }),
      ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
      ...(temperature === undefined ? {} : { temperature }),
      ...(maxTokens === undefined ? {} : { maxTokens }),
    })) {
      writeSse(res, chunk)
    }
  } catch (error) {
    // 客户端断开触发的 abort 不是模型失败,不写错误帧。
    if (!controller.signal.aborted) writeSseEvent(res, 'error', failureOf(error))
  } finally {
    clearInterval(heartbeat)
    res.off('close', onClose)
    if (!res.writableEnded) res.end()
  }
}

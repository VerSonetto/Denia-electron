// Provider configuration, settings and credentials, all stored under the Denia
// home directory (`~/.denia`).
//
// Resolution order for providers:
//   1. `<home>/config.json` — local override used by tests/dev.
//   2. `<home>/settings.yaml` → `llm-openai.providers` — the shared settings
//      document, so the host reuses the user's existing routes.
//   3. environment variables / built-in default.
//
// API keys resolve through `apiKeyEnv`: process environment first, then
// `<home>/.credentials.yaml` (the plaintext refs file Denia writes). Secrets
// never leave the main process.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'

import { isRecord } from './core/util.ts'

export type WireProtocol =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'gemini-generate-content'

/** Declared provider-native compaction lane for a model route. */
export interface RemoteCompactionConfig {
  enabled?: boolean
  /** Wire API override for the compaction request. */
  api?: WireProtocol
  /** Provider-native compact endpoint (OpenAI V1 `/responses/compact`). */
  endpoint?: string
  /** Streaming Responses compaction endpoint (OpenAI V2 `compaction_trigger`). */
  streamingEndpoint?: string
  v2Endpoint?: string
  v2StreamingEnabled?: boolean
  /** Model id sent to the compaction endpoint when it differs from the chat model. */
  model?: string
}

export interface ProviderModelConfig {
  id: string
  name?: string
  description?: string
  contextWindow?: number
  inputModalities?: string[]
  thinkingSupported?: boolean
  reasoningEfforts?: string[]
  remoteCompaction?: RemoteCompactionConfig
}

/** 一条可独立命名/留空的密钥槽位;磁盘字段名沿用 `apiKeyEnv`(在 keys 里即 `ref`)。 */
export interface ProviderKeyConfig {
  /** 用户命名；可空/缺省。 */
  name?: string
  /** 凭据引用名（.credentials.yaml / 环境变量），磁盘字段名沿用 apiKeyEnv。 */
  ref?: string
  /** 运行期解析出的明文；不落盘。 */
  apiKey?: string
}

export interface ProviderConfig {
  id: string
  name: string
  baseURL: string
  apiKey?: string
  apiKeyEnv?: string
  /** 多密钥槽位（顺序即运行期轮换顺序）；旧的单值 apiKey/apiKeyEnv 仍然有效。 */
  keys?: ProviderKeyConfig[]
  protocol?: WireProtocol
  models: ProviderModelConfig[]
  defaultContextWindow?: number
  defaultMaxTokens?: number
  /** Provider-wide input modalities, used when a model omits its own list. */
  inputModalities?: string[]
  headers?: Record<string, string>
  inlineThinkTags?: boolean
  /** Replay assistant reasoning text back in `chat/completions` history.
   *
   * Off by default: most OpenAI-compatible gateways either ignore it or bill it
   * again on every request, and the text is the largest part of a long coding
   * transcript. Providers whose thinking mode has to see the previous turn's
   * reasoning (interleaved tool calls) can turn it on. The Anthropic protocol
   * keeps replaying signed thinking blocks either way. */
  replayReasoning?: boolean
  /** Request the provider's long cache tier: Anthropic `ttl: "1h"` (with the
   * extended-cache-ttl beta) and OpenAI `prompt_cache_retention: "24h"`. */
  longCache?: boolean
  /** Whether the route accepts OpenAI's `prompt_cache_key` body field. Strict
   * gateways that reject unknown fields can turn it off. Defaults to true. */
  supportsPromptCacheKey?: boolean
}

export interface DefaultSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface AppConfig {
  providers: ProviderConfig[]
  default?: DefaultSelection
}

export type CredentialRefs = Record<string, string>

export interface CredentialInfo {
  configured: boolean
  source?: 'environment' | 'file'
  writable: boolean
}

export function resolveHome(): string {
  const fromEnv = process.env.DENIA_HOME?.trim()
  if (fromEnv) return path.resolve(fromEnv)
  // The legacy data directory: sessions, settings, credentials, projects.
  return path.join(os.homedir(), '.denia')
}

export function configPath(home: string): string {
  return path.join(home, 'config.json')
}

export function settingsPath(home: string): string {
  return path.join(home, 'settings.yaml')
}

export function credentialsPath(home: string): string {
  return path.join(home, '.credentials.yaml')
}

function readYamlFile(file: string): unknown {
  if (!fs.existsSync(file)) return null
  try {
    return parseYaml(fs.readFileSync(file, 'utf8')) as unknown
  } catch {
    return null
  }
}

function writeYamlFile(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, stringifyYaml(value, { lineWidth: 0 }), 'utf8')
}

export function loadSettings(home: string): Record<string, unknown> | null {
  const parsed = readYamlFile(settingsPath(home))
  return isRecord(parsed) ? parsed : null
}

export function saveSettingsNamespace(home: string, namespace: string, value: unknown): void {
  const document = loadSettings(home) ?? {}
  document[namespace] = value
  writeYamlFile(settingsPath(home), document)
}

// —— credentials ——

export function loadCredentialRefs(home: string): CredentialRefs {
  const parsed = readYamlFile(credentialsPath(home))
  if (!isRecord(parsed) || !isRecord(parsed.refs)) return {}
  const refs: CredentialRefs = {}
  for (const [key, value] of Object.entries(parsed.refs)) {
    if (typeof value === 'string' && value.trim() !== '') refs[key] = value
  }
  return refs
}

function saveCredentialRefs(home: string, refs: CredentialRefs): void {
  writeYamlFile(credentialsPath(home), { version: 1, refs })
}

export function credentialInfo(home: string, refs: string[]): Record<string, CredentialInfo> {
  const stored = loadCredentialRefs(home)
  const out: Record<string, CredentialInfo> = {}
  for (const ref of refs) {
    if (process.env[ref]?.trim()) {
      out[ref] = { configured: true, source: 'environment', writable: false }
    } else if (stored[ref]?.trim()) {
      out[ref] = { configured: true, source: 'file', writable: true }
    } else {
      out[ref] = { configured: false, writable: true }
    }
  }
  return out
}

export function setCredential(home: string, ref: string, value: string): void {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) throw new Error(`凭据引用名非法:${ref}`)
  if (value.trim() === '') throw new Error('凭据值不能为空')
  if (process.env[ref]?.trim()) {
    throw new Error(`凭据 ${ref} 已被进程环境变量覆盖;请在启动器中取消该环境变量后再写入`)
  }
  const refs = loadCredentialRefs(home)
  refs[ref] = value.trim()
  saveCredentialRefs(home, refs)
}

export function unsetCredential(home: string, ref: string): void {
  const refs = loadCredentialRefs(home)
  if (!(ref in refs)) return
  delete refs[ref]
  saveCredentialRefs(home, refs)
}

function resolveSecret(ref: string | undefined, credentials: CredentialRefs): string | undefined {
  if (!ref) return undefined
  const fromEnv = process.env[ref]
  if (fromEnv?.trim()) return fromEnv.trim()
  const stored = credentials[ref]
  return stored?.trim() ? stored.trim() : undefined
}

// —— providers ——

function normalizeProtocol(value: unknown): WireProtocol {
  return value === 'openai-responses' ||
    value === 'anthropic-messages' ||
    value === 'gemini-generate-content' ||
    value === 'openai-completions'
    ? value
    : 'openai-completions'
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out = value.filter((entry): entry is string => typeof entry === 'string')
  return out.length > 0 ? out : undefined
}

function remoteCompactionFromRaw(raw: unknown): RemoteCompactionConfig | undefined {
  if (!isRecord(raw)) return undefined
  const out: RemoteCompactionConfig = {
    ...(typeof raw.enabled === 'boolean' ? { enabled: raw.enabled } : {}),
    ...(typeof raw.api === 'string' ? { api: normalizeProtocol(raw.api) } : {}),
    ...(typeof raw.endpoint === 'string' && raw.endpoint.trim() ? { endpoint: raw.endpoint.trim() } : {}),
    ...(typeof raw.streamingEndpoint === 'string' && raw.streamingEndpoint.trim()
      ? { streamingEndpoint: raw.streamingEndpoint.trim() }
      : {}),
    ...(typeof raw.v2Endpoint === 'string' && raw.v2Endpoint.trim()
      ? { v2Endpoint: raw.v2Endpoint.trim() }
      : {}),
    ...(typeof raw.v2StreamingEnabled === 'boolean'
      ? { v2StreamingEnabled: raw.v2StreamingEnabled }
      : {}),
    ...(typeof raw.model === 'string' && raw.model.trim() ? { model: raw.model.trim() } : {}),
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function modelFromRaw(raw: unknown): ProviderModelConfig | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id.trim() === '') return null
  const remoteCompaction = remoteCompactionFromRaw(raw.remoteCompaction)
  return {
    id: raw.id,
    ...(typeof raw.name === 'string' ? { name: raw.name } : {}),
    ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
    ...(typeof raw.contextWindow === 'number' ? { contextWindow: raw.contextWindow } : {}),
    ...(stringArray(raw.inputModalities) ? { inputModalities: stringArray(raw.inputModalities) } : {}),
    ...(typeof raw.thinkingSupported === 'boolean' ? { thinkingSupported: raw.thinkingSupported } : {}),
    ...(stringArray(raw.reasoningEfforts) ? { reasoningEfforts: stringArray(raw.reasoningEfforts) } : {}),
    ...(remoteCompaction ? { remoteCompaction } : {}),
  }
}

function headersFromRaw(raw: unknown): Record<string, string> | undefined {
  if (!isRecord(raw)) return undefined
  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string') headers[key] = value
  }
  return Object.keys(headers).length > 0 ? headers : undefined
}

/** `keys` 数组解析:名称可空、ref 可空;完全空的条目丢弃。 */
function keysFromRaw(raw: unknown, credentials: CredentialRefs): ProviderKeyConfig[] {
  if (!Array.isArray(raw)) return []
  const keys: ProviderKeyConfig[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    const name =
      typeof entry.name === 'string' && entry.name.trim() !== '' ? entry.name.trim() : undefined
    const ref =
      typeof entry.apiKeyEnv === 'string' && entry.apiKeyEnv.trim() !== ''
        ? entry.apiKeyEnv.trim()
        : undefined
    const inline = typeof entry.apiKey === 'string' && entry.apiKey.trim() !== ''
      ? entry.apiKey.trim()
      : undefined
    // ref 优先(凭据链),否则用条目自带的明文(config.json 场景)。
    const apiKey = ref ? resolveSecret(ref, credentials) : inline
    if (!name && !ref && !apiKey) continue
    keys.push({
      ...(name ? { name } : {}),
      ...(ref ? { ref } : {}),
      ...(apiKey ? { apiKey } : {}),
    })
  }
  return keys
}

/** 旧单 key 配置合成的唯一槽位:apiKeyEnv 优先,其次 config.json 里直接写的 apiKey。 */
function legacyKeysFromRaw(
  raw: Record<string, unknown>,
  apiKeyEnv: string | undefined,
  credentials: CredentialRefs,
): ProviderKeyConfig[] {
  if (apiKeyEnv) {
    const resolved = resolveSecret(apiKeyEnv, credentials)
    return [{ ref: apiKeyEnv, ...(resolved ? { apiKey: resolved } : {}) }]
  }
  if (typeof raw.apiKey === 'string' && raw.apiKey.trim() !== '') {
    return [{ apiKey: raw.apiKey.trim() }]
  }
  return []
}

function providerFromRaw(
  id: string,
  raw: unknown,
  credentials: CredentialRefs,
): ProviderConfig | null {
  if (!isRecord(raw) || typeof raw.baseURL !== 'string' || raw.baseURL.trim() === '') return null
  const models = Array.isArray(raw.models)
    ? raw.models.map(modelFromRaw).filter((model): model is ProviderModelConfig => model !== null)
    : []
  const apiKeyEnv = typeof raw.apiKeyEnv === 'string' ? raw.apiKeyEnv : undefined
  const keys = keysFromRaw(raw.keys, credentials)
  return {
    id,
    name: typeof raw.displayName === 'string' && raw.displayName.trim() ? raw.displayName : id,
    baseURL: raw.baseURL,
    ...(apiKeyEnv ? { apiKeyEnv } : {}),
    ...(resolveSecret(apiKeyEnv, credentials) ? { apiKey: resolveSecret(apiKeyEnv, credentials) } : {}),
    ...(keys.length > 0
      ? { keys }
      : apiKeyEnv || typeof raw.apiKey === 'string'
        ? { keys: legacyKeysFromRaw(raw, apiKeyEnv, credentials) }
        : {}),
    protocol: normalizeProtocol(raw.protocol),
    models,
    ...(stringArray(raw.inputModalities) ? { inputModalities: stringArray(raw.inputModalities) } : {}),
    ...(typeof raw.defaultContextWindow === 'number' ? { defaultContextWindow: raw.defaultContextWindow } : {}),
    ...(typeof raw.defaultMaxTokens === 'number' ? { defaultMaxTokens: raw.defaultMaxTokens } : {}),
    ...(headersFromRaw(raw.headers) ? { headers: headersFromRaw(raw.headers) } : {}),
    ...(typeof raw.inlineThinkTags === 'boolean' ? { inlineThinkTags: raw.inlineThinkTags } : {}),
    ...(raw.replayReasoning === true ? { replayReasoning: true } : {}),
    ...(raw.longCache === true ? { longCache: true } : {}),
    supportsPromptCacheKey: raw.supportsPromptCacheKey !== false,
  }
}

export function configFromSettings(
  settings: Record<string, unknown>,
  credentials: CredentialRefs,
): AppConfig | null {
  const section = settings['llm-openai']
  if (!isRecord(section) || !isRecord(section.providers)) return null
  const providers: ProviderConfig[] = []
  for (const [id, raw] of Object.entries(section.providers)) {
    const provider = providerFromRaw(id, raw, credentials)
    if (provider) providers.push(provider)
  }
  if (providers.length === 0) return null
  return {
    providers,
    default: { provider: providers[0]!.id, model: providers[0]!.models[0]?.id ?? 'default' },
  }
}

function envProvider(): ProviderConfig | null {
  const baseURL = process.env.DENIA_OPENAI_BASE_URL?.trim()
  if (!baseURL) return null
  const models = (process.env.DENIA_OPENAI_MODELS ?? process.env.DENIA_MODEL ?? 'default')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .map((id) => ({ id, name: id }))
  return {
    id: 'openai',
    name: process.env.DENIA_OPENAI_NAME?.trim() || 'OpenAI 兼容',
    baseURL,
    apiKey: process.env.DENIA_OPENAI_API_KEY?.trim() ?? '',
    apiKeyEnv: process.env.DENIA_OPENAI_API_KEY_ENV?.trim(),
    protocol: 'openai-completions',
    models,
  }
}

export function defaultConfig(): AppConfig {
  const provider = envProvider() ?? {
    id: 'openai',
    name: 'OpenAI 兼容',
    baseURL: 'https://api.openai.com/v1',
    apiKey: '',
    apiKeyEnv: 'OPENAI_API_KEY',
    protocol: 'openai-completions' as const,
    models: [{ id: 'gpt-4o-mini', name: 'gpt-4o-mini', contextWindow: 128_000 }],
  }
  return {
    providers: [provider],
    default: { provider: provider.id, model: provider.models[0]?.id ?? 'default' },
  }
}

export function loadConfig(home: string): AppConfig {
  const file = configPath(home)
  if (fs.existsSync(file)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as AppConfig
      if (Array.isArray(parsed.providers) && parsed.providers.length > 0) {
        // config.json 是手写覆盖:把 apiKeyEnv 一并解析成运行期明文,同时补齐 keys,
        // 让下游只需要看 resolveApiKeys。
        const credentials = loadCredentialRefs(home)
        parsed.providers = parsed.providers.map((provider) =>
          normalizeFileProvider(provider, credentials),
        )
        return parsed
      }
    } catch {
      // A broken override must not take the host down: fall through to shared settings.
    }
  }
  const settings = loadSettings(home)
  if (settings) {
    const fromSettings = configFromSettings(settings, loadCredentialRefs(home))
    if (fromSettings) return fromSettings
  }
  return defaultConfig()
}

export function saveConfig(home: string, config: AppConfig): void {
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(configPath(home), JSON.stringify(config, null, 2) + '\n', 'utf8')
}

/** config.json 里的 provider:补齐 keys,并把 apiKeyEnv 解析成运行期明文。 */
function normalizeFileProvider(
  provider: ProviderConfig,
  credentials: CredentialRefs,
): ProviderConfig {
  if (!isRecord(provider)) return provider
  const apiKeyEnv = typeof provider.apiKeyEnv === 'string' && provider.apiKeyEnv.trim() !== ''
    ? provider.apiKeyEnv.trim()
    : undefined
  const keys = keysFromRaw(provider.keys, credentials)
  if (keys.length > 0) {
    return { ...provider, keys }
  }
  if (apiKeyEnv) {
    const resolved = resolveSecret(apiKeyEnv, credentials)
    return { ...provider, apiKeyEnv, keys: [{ ref: apiKeyEnv, ...(resolved ? { apiKey: resolved } : {}) }] }
  }
  if (typeof provider.apiKey === 'string' && provider.apiKey.trim() !== '') {
    return { ...provider, keys: [{ apiKey: provider.apiKey.trim() }] }
  }
  return provider
}

/** 返回主 key:显式 apiKey → 第一把已解析的 keys → 环境变量。 */
export function resolveApiKey(provider: ProviderConfig): string | undefined {
  if (provider.apiKey?.trim()) return provider.apiKey.trim()
  for (const key of provider.keys ?? []) {
    if (key.apiKey?.trim()) return key.apiKey.trim()
  }
  if (provider.apiKeyEnv) {
    const value = process.env[provider.apiKeyEnv]
    if (value?.trim()) return value.trim()
  }
  return undefined
}

/**
 * 运行期可用的全部密钥:按 `keys` 顺序去重去空白。
 * 没有 keys(纯旧配置)时回退到 `resolveApiKey` 的单值结果。
 * 运行期轮换(key 失效后换下一把)由调用方按此顺序推进游标。
 */
export function resolveApiKeys(provider: ProviderConfig): string[] {
  const keys: string[] = []
  const seen = new Set<string>()
  for (const entry of provider.keys ?? []) {
    const value = entry.apiKey?.trim()
    if (!value || seen.has(value)) continue
    seen.add(value)
    keys.push(value)
  }
  if (keys.length > 0) return keys
  const single = resolveApiKey(provider)
  return single ? [single] : []
}

export function resolveDefault(config: AppConfig): DefaultSelection {
  const first = config.providers[0]
  const fallback = { provider: first?.id ?? 'openai', model: first?.models[0]?.id ?? 'default' }
  const candidate = config.default
  if (!candidate) return fallback
  const provider = config.providers.find((entry) => entry.id === candidate.provider)
  if (!provider) return fallback
  if (!provider.models.some((model) => model.id === candidate.model)) return fallback
  return candidate
}

export function findProvider(config: AppConfig, id: string): ProviderConfig | undefined {
  return config.providers.find((provider) => provider.id === id)
}

function mcpSecretsOf(value: unknown): { path: string[]; set: boolean }[] {
  if (!isRecord(value) || !Array.isArray(value.servers)) return []
  const out: { path: string[]; set: boolean }[] = []
  value.servers.forEach((entry, index) => {
    if (!isRecord(entry)) return
    if (isRecord(entry.env)) {
      for (const [key, secret] of Object.entries(entry.env)) {
        out.push({ path: ['servers', String(index), 'env', key], set: typeof secret === 'string' && secret !== '' })
      }
    }
    if (isRecord(entry.headers)) {
      for (const [key, secret] of Object.entries(entry.headers)) {
        out.push({ path: ['servers', String(index), 'headers', key], set: typeof secret === 'string' && secret !== '' })
      }
    }
  })
  return out
}

/** Secret metadata for provider profiles (values themselves never leave). */
function llmSecretsOf(value: unknown): { path: string[]; set: boolean }[] {
  if (!isRecord(value) || !isRecord(value.providers)) return []
  const out: { path: string[]; set: boolean }[] = []
  for (const [id, raw] of Object.entries(value.providers)) {
    if (!isRecord(raw)) continue
    if (typeof raw.apiKey === 'string' && raw.apiKey.trim() !== '') {
      out.push({ path: ['providers', id, 'apiKey'], set: true })
    }
    if (Array.isArray(raw.keys)) {
      raw.keys.forEach((entry, index) => {
        if (isRecord(entry) && typeof entry.apiKey === 'string' && entry.apiKey.trim() !== '') {
          out.push({ path: ['providers', id, 'keys', String(index), 'apiKey'], set: true })
        }
      })
    }
  }
  return out
}

/**
 * Strip runtime-resolved plaintext from a provider profile.
 *
 * `apiKey` and `keys[].apiKey` are resolved from the credential chain at load
 * time; they must never travel over HTTP. Reference names (`apiKeyEnv`, key
 * `ref`) are not secrets and stay, so the UI can keep editing the route.
 */
function redactProviderProfile(value: unknown): unknown {
  if (!isRecord(value)) return value
  const next: Record<string, unknown> = { ...value }
  delete next.apiKey
  if (Array.isArray(next.keys)) {
    next.keys = next.keys.map((entry) => {
      if (!isRecord(entry)) return entry
      const copy: Record<string, unknown> = { ...entry }
      delete copy.apiKey
      return copy
    })
  }
  return next
}

/** Redact the `llm-openai` namespace: inline provider keys and key-slot values. */
function redactLlmNamespace(value: unknown): unknown {
  if (!isRecord(value) || !isRecord(value.providers)) return value
  const providers: Record<string, unknown> = {}
  for (const [id, profile] of Object.entries(value.providers)) {
    providers[id] = redactProviderProfile(profile)
  }
  return { ...value, providers }
}

/** MCP env/header values are credentials; expose only their names. */
function redactMcpNamespace(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.servers)) return value
  return {
    ...value,
    servers: value.servers.map((entry) => {
      if (!isRecord(entry)) return entry
      const next: Record<string, unknown> = { ...entry }
      if (isRecord(entry.env)) {
        next.env = Object.fromEntries(Object.keys(entry.env).map((key) => [key, '']))
      }
      if (isRecord(entry.headers)) {
        next.headers = Object.fromEntries(Object.keys(entry.headers).map((key) => [key, '']))
      }
      return next
    }),
  }
}

function redactSettingsValue(ns: string, value: unknown): unknown {
  if (ns === 'llm-openai') return redactLlmNamespace(value)
  if (ns === 'mcp') return redactMcpNamespace(value)
  return value
}

export interface SettingsDescribeOptions {
  /** Remote callers must not learn host absolute paths or secret values. */
  remote?: boolean
}

/** Settings namespace shape the web UI renders (`SettingsDescribe`). */
export function settingsDescribe(
  home: string,
  config: AppConfig,
  options: SettingsDescribeOptions = {},
) {
  const document = loadSettings(home)
  const namespaces: {
    ns: string
    value: unknown
    revision: number
    applies: 'live' | 'restart'
    secrets: { path: string[]; set: boolean }[]
  }[] = []
  if (document) {
    for (const ns of ['console', 'llm-openai', 'mcp']) {
      if (document[ns] === undefined) continue
      namespaces.push({
        ns,
        value: redactSettingsValue(ns, document[ns]),
        revision: 1,
        applies: ns === 'llm-openai' ? 'restart' : 'live',
        secrets:
          ns === 'mcp'
            ? mcpSecretsOf(document[ns])
            : ns === 'llm-openai'
              ? llmSecretsOf(document[ns])
              : [],
      })
    }
  }
  if (namespaces.length === 0) {
    for (const provider of config.providers) {
      const { apiKey, ...visible } = provider
      namespaces.push({
        ns: `llm-openai/${provider.id}`,
        value: redactProviderProfile(visible),
        revision: 1,
        applies: 'restart',
        secrets: [
          { path: ['apiKey'], set: Boolean(apiKey?.trim()) },
          { path: ['apiKeyEnv'], set: Boolean(provider.apiKeyEnv) },
        ],
      })
    }
  }
  return {
    writable: true,
    ...(options.remote ? {} : { documentPath: settingsPath(home) }),
    namespaces,
  }
}
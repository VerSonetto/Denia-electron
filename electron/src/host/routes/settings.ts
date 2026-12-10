import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'

import { presetRows, presetSettings } from '../../agent/presets.ts'
import type { AppConfig } from '../../config.ts'
import {
  credentialInfo,
  loadConfig,
  loadCredentialRefs,
  loadSettings,
  saveSettingsNamespace,
  setCredential,
  settingsDescribe,
  unsetCredential,
} from '../../config.ts'
import { isRecord } from '../../core/util.ts'
import type { McpManager } from '../../mcp/manager.ts'
import type { SubagentRuntime } from '../../subagents/runtime.ts'
import { subagentPolicyConcurrency } from '../helpers.ts'
import { apiError, json, notImplemented, readJson, safeDecode } from '../http.ts'

export interface SettingsApiContext {
  home: string
  config: () => AppConfig
  setConfig: (next: AppConfig) => void
  mcp: McpManager
  subagents: SubagentRuntime
  describedToolNames: () => string[]
  reloadMcp: () => Promise<void>
  broadcast: (event: { type: string; [key: string]: unknown }) => void
  /** 远程设备读设置时不返回本机绝对路径。 */
  remote?: boolean
}

export async function handleSettingsApi(
  ctx: SettingsApiContext,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  url: URL,
  method: string,
): Promise<boolean> {
  if (pathname === '/api/settings' && method === 'GET') {
    json(res, 200, settingsDescribe(ctx.home, ctx.config(), { remote: ctx.remote === true }))
    return true
  }
  const settingsMatch = /^\/api\/settings\/(.+)$/.exec(pathname)
  if (settingsMatch && (method === 'PATCH' || method === 'PUT')) {
    const ns = safeDecode(settingsMatch[1]!)
    const body = await readJson(req)
    if (ns === 'subagent-policy') {
      const value = body.value
      if (
        !isRecord(value) ||
        !Number.isInteger(value.maxConcurrentRuns) ||
        (value.maxConcurrentRuns as number) < 1 ||
        (value.maxConcurrentRuns as number) > 64
      ) {
        apiError(res, 400, 'subagent-policy/invalid', 'maxConcurrentRuns 必须是 1–64 的整数')
        return true
      }
    }
    // The describe endpoint strips secrets, so a client editing one route
    // sends the namespace back without them. Carry the stored values over for
    // providers/servers that still exist instead of destroying inline keys.
    const previous = loadSettings(ctx.home)?.[ns]
    const value =
      ns === 'llm-openai'
        ? preserveLlmSecrets(previous, body.value)
        : ns === 'mcp'
          ? preserveMcpSecrets(previous, body.value)
          : body.value
    saveSettingsNamespace(ctx.home, ns, value)
    ctx.setConfig(loadConfig(ctx.home))
    if (ns === 'subagent-policy') {
      ctx.subagents.setConcurrencyLimit(subagentPolicyConcurrency(ctx.home))
    }
    if (ns === 'mcp') {
      await ctx.reloadMcp()
      ctx.broadcast({ type: 'mcp-updated' })
    }
    ctx.broadcast({ type: 'settings-updated' })
    json(res, 200, { revision: 1, applies: 'restart' })
    return true
  }
  if (pathname === '/api/credentials' && method === 'GET') {
    const refs = (url.searchParams.get('refs') ?? '')
      .split(',')
      .map((ref) => ref.trim())
      .filter(Boolean)
    json(res, 200, { credentials: credentialInfo(ctx.home, refs) })
    return true
  }
  // 本机桌面应用:凭据存在本机明文 YAML,读取回显供设置界面查看/编辑。
  // 只允许 provider 配置里声明过的引用名;任意 process.env 名与任意
  // .credentials.yaml 键都不能借这个接口探测/读取。
  const credentialValueMatch = /^\/api\/credentials\/(.+)\/value$/.exec(pathname)
  if (credentialValueMatch && method === 'GET') {
    const ref = safeDecode(credentialValueMatch[1]!)
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) {
      apiError(res, 400, 'credential/invalid', '凭据引用名非法')
      return true
    }
    if (!declaredCredentialRefs(ctx.config()).has(ref)) {
      apiError(res, 404, 'credential/not-found', '该凭据引用未被任何模型提供商声明')
      return true
    }
    const value = process.env[ref]?.trim() || loadCredentialRefs(ctx.home)[ref]?.trim() || ''
    json(res, 200, { value })
    return true
  }
  if (pathname.startsWith('/api/credentials/') && (method === 'PUT' || method === 'DELETE')) {
    const ref = safeDecode(pathname.slice('/api/credentials/'.length))
    try {
      if (method === 'PUT') {
        const body = await readJson(req)
        if (typeof body.value !== 'string') {
          apiError(res, 400, 'credential/invalid-value', 'value 必须是字符串')
          return true
        }
        setCredential(ctx.home, ref, body.value)
      } else {
        unsetCredential(ctx.home, ref)
      }
      ctx.broadcast({ type: 'credentials-updated' })
      json(res, 200, { ok: true, credentials: credentialInfo(ctx.home, [ref]) })
    } catch (error) {
      apiError(res, 400, 'credential/invalid', errorMessage(error))
    }
    return true
  }

  if (pathname === '/api/agent-presets' && method === 'GET') {
    json(res, 200, {
      ...presetSettings(ctx.home),
      root: path.join(ctx.home, 'agent-presets'),
      tools: ctx.describedToolNames(),
      presets: presetRows(ctx.home),
    })
    return true
  }
  const presetMatch = /^\/api\/agent-presets\/([^/]+)$/.exec(pathname)
  if (presetMatch && method === 'GET') {
    const id = safeDecode(presetMatch[1]!)
    const preset = presetRows(ctx.home).find((entry) => entry.id === id)
    if (!preset) {
      apiError(res, 404, 'preset/not-found', 'preset not found')
      return true
    }
    json(res, 200, { preset, text: '', spec: null })
    return true
  }
  if (pathname.startsWith('/api/agent-presets') && method !== 'GET') {
    notImplemented(res, pathname)
    return true
  }

  return false
}

/** References a provider actually declares; anything else is not readable. */
function declaredCredentialRefs(config: AppConfig): Set<string> {
  const refs = new Set<string>()
  for (const provider of config.providers) {
    if (typeof provider.apiKeyEnv === 'string' && provider.apiKeyEnv.trim() !== '') {
      refs.add(provider.apiKeyEnv.trim())
    }
  }
  return refs
}

/**
 * `settingsDescribe` omits inline provider secrets, so an edit round-trip must
 * put them back. Deleted providers are not resurrected.
 */
function preserveLlmSecrets(previous: unknown, next: unknown): unknown {
  if (
    !isRecord(previous) ||
    !isRecord(next) ||
    !isRecord(previous.providers) ||
    !isRecord(next.providers)
  ) {
    return next
  }
  const providers: Record<string, unknown> = {}
  for (const [id, profile] of Object.entries(next.providers)) {
    if (!isRecord(profile)) {
      providers[id] = profile
      continue
    }
    const before = previous.providers[id]
    const merged: Record<string, unknown> = { ...profile }
    if (isRecord(before)) {
      if (!('apiKey' in merged) && typeof before.apiKey === 'string') {
        merged.apiKey = before.apiKey
      }
      const beforeKeys = Array.isArray(before.keys) ? before.keys : null
      if (beforeKeys) {
        const incoming: unknown[] = Array.isArray(merged.keys) ? merged.keys : []
        merged.keys = incoming.map((entry, index) => {
          if (!isRecord(entry)) return entry
          const ref = typeof entry.apiKeyEnv === 'string' ? entry.apiKeyEnv : undefined
          const match = ref
            ? beforeKeys.find(
                (candidate) => isRecord(candidate) && candidate.apiKeyEnv === ref,
              )
            : beforeKeys[index]
          if (isRecord(match) && !('apiKey' in entry) && typeof match.apiKey === 'string') {
            return { ...entry, apiKey: match.apiKey }
          }
          return entry
        })
      }
    }
    providers[id] = merged
  }
  return { ...next, providers }
}

/** Same round-trip protection for MCP env/header values (matched by server id). */
function preserveMcpSecrets(previous: unknown, next: unknown): unknown {
  if (
    !isRecord(previous) ||
    !isRecord(next) ||
    !Array.isArray(previous.servers) ||
    !Array.isArray(next.servers)
  ) {
    return next
  }
  const before = new Map<string, Record<string, unknown>>()
  for (const server of previous.servers) {
    if (isRecord(server) && typeof server.id === 'string') before.set(server.id, server)
  }
  return {
    ...next,
    servers: next.servers.map((server) => {
      if (!isRecord(server) || typeof server.id !== 'string') return server
      const old = before.get(server.id)
      if (!old) return server
      const copy: Record<string, unknown> = { ...server }
      for (const field of ['env', 'headers'] as const) {
        const incoming = server[field]
        const stored = old[field]
        if (!isRecord(incoming) || !isRecord(stored)) continue
        copy[field] = Object.fromEntries(
          Object.entries(incoming).map(([key, value]) => [
            key,
            value === '' && typeof stored[key] === 'string' ? stored[key] : value,
          ]),
        )
      }
      return copy
    }),
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

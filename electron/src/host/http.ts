import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'

import type { ApprovalAnswer } from '../agent/gate.ts'
import type { ImageData, QuotedContext } from '../core/wire.ts'
import { isRecord } from '../core/util.ts'

/** An HTTP-shaped failure thrown from a route helper (status survives the catch). */
export class HttpError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
  }
}

export function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

export function apiError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
): void {
  json(res, status, { error: { code, message } })
}

function isJsonContentType(req: IncomingMessage): boolean {
  const raw = req.headers['content-type']
  const value = Array.isArray(raw) ? raw[0] : raw
  const media = (value ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  return media === 'application/json' || media.endsWith('+json')
}

export async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  // A cross-site "simple request" can only send text/plain (or form data)
  // without a CORS preflight. Requiring JSON whenever a body is present makes
  // that bypass fail before the body is parsed. Requests with no body at all
  // (cancel/compact style POSTs) keep working without a header.
  const declaredLength = Number(req.headers['content-length'] ?? '0')
  const hasBody = (Number.isFinite(declaredLength) && declaredLength > 0) ||
    req.headers['transfer-encoding'] !== undefined
  if (hasBody && !isJsonContentType(req)) {
    throw new HttpError(415, 'http/unsupported-media-type', '请求体必须是 application/json')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = chunk as Buffer
    size += buffer.length
    if (size > 64 * 1024 * 1024) throw new HttpError(413, 'http/body-too-large', '请求体超过 64MB 上限')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    throw new HttpError(400, 'http/bad-json', '请求体不是合法 JSON')
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, 'http/bad-json', '请求体必须是 JSON 对象')
  }
  return parsed as Record<string, unknown>
}

export function queryNumber(url: URL, key: string): number | undefined {
  const raw = url.searchParams.get(key)
  if (raw === null || raw === '') return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

export function sseHeaders(): Record<string, string> {
  return {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  }
}

export function writeSse(res: ServerResponse, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return
  try {
    res.write(`data: ${JSON.stringify(payload)}\n\n`)
  } catch {
    /* client went away; close handler cleans up */
  }
}

/** Named SSE frame; the web client reads `event: error` as a failure frame. */
export function writeSseEvent(res: ServerResponse, event: string, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`)
  } catch {
    /* client went away; close handler cleans up */
  }
}

export function mimeOf(file: string): string {
  const ext = path.extname(file).toLowerCase()
  switch (ext) {
    case '.html':
      return 'text/html; charset=utf-8'
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8'
    case '.css':
      return 'text/css; charset=utf-8'
    case '.json':
    case '.map':
      return 'application/json; charset=utf-8'
    case '.svg':
      return 'image/svg+xml'
    case '.png':
      return 'image/png'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.gif':
      return 'image/gif'
    case '.webp':
      return 'image/webp'
    case '.ico':
      return 'image/x-icon'
    case '.woff':
      return 'font/woff'
    case '.woff2':
      return 'font/woff2'
    case '.ttf':
      return 'font/ttf'
    case '.wasm':
      return 'application/wasm'
    case '.txt':
    case '.md':
      return 'text/plain; charset=utf-8'
    case '.gz':
      return 'application/gzip'
    case '.br':
      return 'application/octet-stream'
    default:
      return 'application/octet-stream'
  }
}

export function notImplemented(res: ServerResponse, pathname: string): void {
  apiError(res, 501, 'not-implemented', `${pathname} 尚未迁移到 TypeScript 宿主`)
}

export function jsonOrError(res: ServerResponse, build: () => unknown): void {
  try {
    json(res, 200, build())
  } catch (error) {
    apiError(res, 400, 'fs/bad-request', errorMessage(error))
  }
}

export function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
}

export function isDirectory(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory()
  } catch {
    return false
  }
}

export function parseImages(value: unknown): ImageData[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null)
    .filter((entry) => typeof entry.mime === 'string' && typeof entry.data === 'string')
    .map((entry) => ({ mime: entry.mime as string, data: entry.data as string }))
}

/** Keep limits in sync with the composer. Measure raw UTF-8, including indentation. */
export function parsePromptQuotes(value: unknown): QuotedContext[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 32) throw new Error('引用必须是数组，且最多包含 32 条')
  let total = 0
  return value.map((entry: unknown) => {
    if (!isRecord(entry)) throw new Error('引用格式无效')
    const { title, text } = entry
    if (typeof title !== 'string' || !title.trim() || Buffer.byteLength(title) > 200) {
      throw new Error('引用标题不能为空或超过 200 字节')
    }
    if (typeof text !== 'string' || !text.trim()) throw new Error('引用正文不能为空')
    const bytes = Buffer.byteLength(text)
    if (bytes > 64 * 1024) throw new Error('单条引用正文不能超过 64 KiB')
    total += bytes
    if (total > 256 * 1024) throw new Error('引用正文合计不能超过 256 KiB')
    return { title, text }
  })
}

export function approvalAnswerOf(body: Record<string, unknown>): ApprovalAnswer | null {
  const decision = body.decision
  let choice: ApprovalAnswer['choice']
  switch (decision) {
    // Legacy web UI values and the preset values are both accepted.
    case 'allow-once':
    case 'accept':
      choice = 'accept'
      break
    case 'allow-session':
    case 'accept-for-session':
      choice = 'accept-for-session'
      break
    case 'accept-with-rule':
      choice = 'accept-with-rule'
      break
    case 'reject':
    case 'decline':
      choice = 'decline'
      break
    case 'cancel':
      choice = 'cancel'
      break
    default:
      return null
  }
  const hasPlan =
    body.executeMode !== undefined || body.selection !== undefined || body.feedback !== undefined
  if (!hasPlan) return { choice }
  const selection =
    isRecord(body.selection) &&
    typeof body.selection.provider === 'string' &&
    typeof body.selection.model === 'string'
      ? {
          provider: body.selection.provider,
          model: body.selection.model,
          ...(typeof body.selection.reasoningEffort === 'string'
            ? { reasoningEffort: body.selection.reasoningEffort }
            : {}),
        }
      : undefined
  return {
    choice,
    plan: {
      outcome:
        choice === 'decline' ? 'rejected' : choice === 'cancel' ? 'cancelled' : 'allowed-once',
      ...(body.executeMode === 'full' || body.executeMode === 'auto-edit'
        ? { executeMode: body.executeMode }
        : {}),
      ...(selection ? { selection } : {}),
      ...(typeof body.feedback === 'string' ? { feedback: body.feedback } : {}),
    },
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

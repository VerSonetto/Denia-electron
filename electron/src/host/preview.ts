// Project file reader preview assets.
//
// The HTML preview is an iframe pointed at a **path-shaped** URL
// (`/api/fs/preview/<rootToken>/<relative path>`), so the browser resolves
// `./style.css`, `../img/a.png`, fonts, media and source maps against the same
// route. This module owns that route: it turns a project-relative file into a
// browser resource instead of a text response.
//
// Security boundary (independent from the frontend iframe sandbox):
//   - every path is resolved twice (lexically and through `realpath`) and must
//     stay under the decoded project root; symlinks are not followed;
//   - only browser-friendly, non-executable extensions are served;
//   - every response carries a CSP with `script-src 'none'`, no `connect-src`
//     and no form submissions, so an HTML/SVG asset cannot run code or exfiltrate
//     project data even if the iframe sandbox is misconfigured.
//
// Scripts are intentionally NOT executable here: the preview shares Denia's
// origin, and a project file is otherwise arbitrary code. CSS, images, fonts,
// SVG, PDF and media all load normally; interactive HTML needs an explicit,
// separately-designed sandboxed runtime rather than a flag on this route.

import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'

import { tokensEqual } from './auth.ts'

const PREVIEW_PREFIX = '/api/fs/preview/'

export interface PreviewAuth {
  /**
   * Per-process capability embedded in the preview URL. The iframe is
   * sandboxed (opaque origin), so it cannot send the API token header or the
   * SameSite cookie; the unguessable path capability is what authenticates
   * every document and relative subresource request.
   */
  previewKey: string
  /**
   * Legacy URLs (project path only) carry no capability. They are accepted
   * only when the request itself is authenticated (local token or paired
   * device), which keeps older clients working without leaving the route open.
   */
  authorizeLegacy: () => boolean
}

/** Browser assets can be much larger than source files; videos still stream/range. */
const PREVIEW_MAX_BYTES = 128 * 1024 * 1024

/**
 * Strict CSP for every preview response.
 *
 * `script-src 'none'` blocks inline, external, module, event-handler and
 * `javascript:` scripts. `connect-src 'none'` plus `form-action 'none'` removes
 * the read/write channels; images/styles/fonts/media may still point at the
 * project or an external CDN, which is what a static preview needs.
 */
const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "object-src 'none'",
  "worker-src 'none'",
  "connect-src 'none'",
  "form-action 'none'",
  "img-src 'self' data: blob: http: https:",
  "style-src 'self' 'unsafe-inline' http: https:",
  "font-src 'self' data: http: https:",
  "media-src 'self' data: blob: http: https:",
  "frame-src 'none'",
  "manifest-src 'self'",
].join('; ')

/**
 * Serve one preview asset. Caller has already authenticated the request and
 * stripped the `/api/` gate; this function owns method/status handling.
 */
export function serveProjectPreview(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  auth: PreviewAuth,
): void {
  const method = req.method ?? 'GET'
  if (method !== 'GET' && method !== 'HEAD') {
    res.writeHead(405, { allow: 'GET, HEAD', 'content-type': 'text/plain; charset=utf-8' })
    res.end('method not allowed')
    return
  }

  const split = splitPreviewPath(pathname)
  if (split === null) {
    previewError(res, 400, '预览地址无效')
    return
  }

  let root: string
  try {
    root = decodePreviewRoot(split.rootToken, auth)
  } catch (error) {
    const failure = error as PreviewFailure
    previewError(res, failure.status ?? 400, errorMessage(error))
    return
  }

  let file: string
  try {
    file = resolvePreviewFile(root, split.file)
  } catch (error) {
    const failure = error as PreviewFailure
    previewError(res, failure.status ?? 400, failure.message)
    return
  }

  const contentType = previewContentType(file)
  if (contentType === null) {
    previewError(res, 404, `不支持预览该资源类型:${path.basename(file)}`)
    return
  }

  let stat: fs.Stats
  try {
    stat = fs.statSync(file)
  } catch {
    previewError(res, 404, '预览资源不存在')
    return
  }
  if (!stat.isFile()) {
    previewError(res, 404, '预览资源不是文件')
    return
  }
  if (stat.size > PREVIEW_MAX_BYTES) {
    previewError(
      res,
      413,
      `资源超过 ${Math.round(PREVIEW_MAX_BYTES / (1024 * 1024))} MiB 预览上限`,
    )
    return
  }

  const range = parseRange(req.headers.range, stat.size)
  if (range === 'invalid') {
    res.writeHead(416, {
      'content-type': 'text/plain; charset=utf-8',
      'content-range': `bytes */${stat.size}`,
      'cache-control': 'no-store',
    })
    res.end('range not satisfiable')
    return
  }

  const start = range === null ? 0 : range.start
  const end = range === null ? stat.size - 1 : range.end
  const partial = range !== null
  // HEAD on an empty file still reports the real (zero) length.
  const length = stat.size === 0 ? 0 : end - start + 1
  const headers: Record<string, string | number> = {
    'content-type': contentType,
    'content-length': length,
    'cache-control': 'no-store',
    'content-security-policy': PREVIEW_CSP,
    'x-content-type-options': 'nosniff',
    'accept-ranges': 'bytes',
    'referrer-policy': 'no-referrer',
  }
  if (partial) {
    headers['content-range'] = `bytes ${start}-${end}/${stat.size}`
  }
  if (contentType === 'application/pdf') {
    headers['content-disposition'] = 'inline'
  }
  // A sandboxed iframe has an opaque origin, so fonts and WebVTT tracks are
  // CORS-mode requests even when their URL is on this host. Their own format
  // is inert; the HTML/CSS that references them stays script-free.
  if (isCorsAsset(contentType)) headers['access-control-allow-origin'] = '*'
  res.writeHead(partial ? 206 : 200, headers)
  if (method === 'HEAD' || stat.size === 0) {
    res.end()
    return
  }
  const stream = fs.createReadStream(file, { start, end })
  stream.on('error', () => {
    // The file can disappear between stat and open. Headers are already out;
    // terminate the response rather than letting an uncaught stream error take
    // the host down.
    res.destroy()
  })
  stream.pipe(res)
}

interface PreviewSplit {
  rootToken: string
  file: string
}

function splitPreviewPath(pathname: string): PreviewSplit | null {
  if (!pathname.startsWith(PREVIEW_PREFIX)) return null
  const rest = pathname.slice(PREVIEW_PREFIX.length)
  const slash = rest.indexOf('/')
  if (slash <= 0) return null
  const rootToken = rest.slice(0, slash)
  const file = rest.slice(slash + 1)
  if (rootToken === '' || file === '') return null
  return { rootToken, file }
}

/**
 * Decode the base64url payload from the URL's first segment.
 *
 * New clients encode `<previewKey>\n<project root>`; the key authenticates
 * every relative asset request even though the sandboxed iframe sends neither
 * a cookie nor an Authorization header. Old clients encode only the project
 * root and must prove their identity on this request instead.
 */
function decodePreviewRoot(token: string, auth: PreviewAuth): string {
  if (!/^[A-Za-z0-9_-]+$/.test(token)) throw previewFailure(400, '项目标识无效')
  let decoded: string
  try {
    decoded = Buffer.from(token, 'base64url').toString('utf8')
  } catch {
    throw previewFailure(400, '项目标识无法解码')
  }
  let projectPath = decoded
  const newline = decoded.indexOf('\n')
  if (newline >= 0) {
    const key = decoded.slice(0, newline)
    projectPath = decoded.slice(newline + 1)
    if (!tokensEqual(key, auth.previewKey)) {
      throw previewFailure(403, '预览凭据无效')
    }
  } else if (!auth.authorizeLegacy()) {
    throw previewFailure(401, '预览需要凭据')
  }
  if (projectPath === '' || projectPath.includes('\u0000')) throw previewFailure(400, '项目标识无效')
  let real: string
  try {
    real = fs.realpathSync(path.resolve(projectPath))
  } catch {
    throw previewFailure(404, '项目目录不存在')
  }
  if (!fs.statSync(real).isDirectory()) throw previewFailure(400, '项目路径不是目录')
  return real
}

interface PreviewFailure extends Error {
  status?: number
}

/**
 * Resolve `relative` under `root` and reject traversal, absolute paths, symlink
 * escapes and non-files. Returns the real (symlink-resolved) file path.
 */
function resolvePreviewFile(root: string, relative: string): string {
  if (relative.includes('\u0000')) throw previewFailure(400, '预览路径无效')
  const target = path.resolve(root, relative)
  if (!inside(root, target)) throw previewFailure(400, '路径越出项目目录')

  let stat: fs.Stats
  try {
    stat = fs.lstatSync(target)
  } catch {
    throw previewFailure(404, '预览资源不存在')
  }
  // Do not follow a user-provided symlink. Parent symlinks that lead outside
  // the root are caught by the realpath containment check below.
  if (stat.isSymbolicLink()) throw previewFailure(400, '不跟随符号链接')
  let real: string
  try {
    real = fs.realpathSync(target)
  } catch {
    throw previewFailure(404, '预览资源不存在')
  }
  if (!inside(root, real)) throw previewFailure(400, '路径越出项目目录')
  if (!fs.statSync(real).isFile()) throw previewFailure(400, '预览资源不是文件')
  return real
}

function inside(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel))
}

function previewFailure(status: number, message: string): PreviewFailure {
  return Object.assign(new Error(message), { status })
}

type ByteRange = { start: number; end: number }

/**
 * Parse one `bytes=` range. A missing header means the whole file; multiple
 * ranges are rejected because the browser then has to reassemble multipart
 * bodies, and local media players all issue a single range.
 */
function parseRange(header: string | undefined, size: number): ByteRange | null | 'invalid' {
  if (header === undefined) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null) return 'invalid'
  const [, rawStart = '', rawEnd = ''] = match
  if (rawStart === '' && rawEnd === '') return 'invalid'
  let start: number
  let end: number
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'invalid'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd === '' ? size - 1 : Number(rawEnd)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start) {
      return 'invalid'
    }
    if (start >= size) return 'invalid'
    end = Math.min(end, size - 1)
  }
  if (size === 0) return 'invalid'
  return { start, end }
}

function isCorsAsset(contentType: string): boolean {
  return contentType.startsWith('font/') ||
    contentType === 'application/vnd.ms-fontobject' ||
    contentType.startsWith('text/vtt')
}

function previewError(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent) {
    res.destroy()
    return
  }
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(message)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Extension → browser MIME allowlist. Executable/script types (`.js`, `.mjs`,
 * `.cjs`, `.wasm`, `.php`, …) are deliberately absent: even with `script-src
 * 'none'`, the preview endpoint should never hand out a runnable source.
 */
function previewContentType(file: string): string | null {
  const extension = path.extname(file).toLowerCase()
  switch (extension) {
    case '.html':
    case '.htm':
      return 'text/html; charset=utf-8'
    case '.css':
      return 'text/css; charset=utf-8'
    case '.svg':
      return 'image/svg+xml'
    case '.png':
      return 'image/png'
    case '.apng':
      return 'image/apng'
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg'
    case '.gif':
      return 'image/gif'
    case '.webp':
      return 'image/webp'
    case '.avif':
      return 'image/avif'
    case '.bmp':
      return 'image/bmp'
    case '.ico':
      return 'image/x-icon'
    case '.woff':
      return 'font/woff'
    case '.woff2':
      return 'font/woff2'
    case '.ttf':
      return 'font/ttf'
    case '.otf':
      return 'font/otf'
    case '.eot':
      return 'application/vnd.ms-fontobject'
    case '.txt':
    case '.md':
    case '.markdown':
      return 'text/plain; charset=utf-8'
    case '.json':
    case '.map':
      return 'application/json; charset=utf-8'
    case '.xml':
      return 'application/xml; charset=utf-8'
    case '.csv':
      return 'text/csv; charset=utf-8'
    case '.pdf':
      return 'application/pdf'
    case '.mp4':
      return 'video/mp4'
    case '.webm':
      return 'video/webm'
    case '.ogv':
      return 'video/ogg'
    case '.mp3':
      return 'audio/mpeg'
    case '.wav':
      return 'audio/wav'
    case '.ogg':
      return 'audio/ogg'
    case '.m4a':
      return 'audio/mp4'
    case '.flac':
      return 'audio/flac'
    case '.vtt':
      return 'text/vtt; charset=utf-8'
    default:
      return null
  }
}

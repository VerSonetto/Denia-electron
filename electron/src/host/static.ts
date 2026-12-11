import crypto from 'node:crypto'
import fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'

import { UnsafePathError, safeResolve } from '../core/paths.ts'
import { localTokenCookie } from './auth.ts'
import { isDirectory, mimeOf } from './http.ts'

export interface StaticInjection {
  token: string
  previewKey: string
}

/** External origin the console reads model metadata from (`web/src/modelMeta.ts`). */
const MODEL_META_ORIGIN = 'https://models.dev'

/**
 * Static asset delivery.
 *
 * Build output already ships `.br` / `.gz` sidecars (wq11 Brotli, console main
 * bundle 4.7 MB → 0.74 MB); this only picks the ready-made entity that matches
 * `Accept-Encoding`, so serving costs no compression CPU at runtime.
 *
 * When `injection` is set the request came from the local console: index.html
 * gets the per-process API token and preview capability inline, plus the
 * SameSite=Strict cookie used by EventSource and WebSocket handshakes (which
 * cannot set request headers). Remote devices never receive either.
 *
 * HTML documents also carry a Content-Security-Policy. Inline `<script>` bodies
 * are allowed through per-response `sha256-` hashes instead of `unsafe-inline`,
 * so the token-injection script and the build's self-heal snippet keep working
 * while an injected string cannot execute.
 */
export function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  webDir: string,
  pathname: string,
  injection: StaticInjection | null = null,
): void {
  if (!isDirectory(webDir)) {
    res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(
      `web UI 构建产物不存在:${webDir}\n请先在 web/ 执行 pnpm install && pnpm build,或用 --web-dir 指定目录。`,
    )
    return
  }
  const webRoot = path.resolve(webDir)
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
  let file: string
  try {
    file = safeResolve(webRoot, relative)
  } catch (error) {
    if (!(error instanceof UnsafePathError)) throw error
    res.writeHead(403)
    res.end('forbidden')
    return
  }
  // The stat only chooses between the requested asset, the SPA entry and a
  // 404. It must not be the proof that reading succeeds: the file can be
  // deleted or replaced between the check and the open, so the read stream
  // below owns every failure that happens after this point.
  if (!statFile(file)?.isFile()) {
    // SPA fallback only for extension-less routes; missing assets stay 404.
    if (path.extname(relative) !== '') {
      res.writeHead(404)
      res.end('not found')
      return
    }
    file = path.join(webRoot, 'index.html')
    if (!statFile(file)?.isFile()) {
      res.writeHead(404)
      res.end('index.html missing')
      return
    }
  }
  // Injected HTML cannot be served from a precompressed sidecar and must not
  // be cached with a stale token; read it as text instead of streaming.
  if (injection && path.basename(file) === 'index.html') {
    serveInjectedIndex(req, res, file, injection)
    return
  }
  // The CSP needs the document source to hash its inline scripts. Reading it
  // here also turns a delete-after-stat race into a plain 404 instead of a
  // stream that fails after the 200 headers went out.
  let html: string | null = null
  if (path.extname(file).toLowerCase() === '.html') {
    html = readText(file)
    if (html === null) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      res.end('not found')
      return
    }
  }
  const headers: Record<string, string | number> = {
    'content-type': mimeOf(file),
    'cache-control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable',
  }
  if (html !== null) headers['content-security-policy'] = contentSecurityPolicy(req, html)
  sendEntity(req, res, file, precompressedFor(req, file), headers)
}

function serveInjectedIndex(
  req: IncomingMessage,
  res: ServerResponse,
  file: string,
  injection: StaticInjection,
): void {
  let html: string
  try {
    html = fs.readFileSync(file, 'utf8')
  } catch {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('index.html unreadable')
    return
  }
  const script =
    '<script>' +
    `window.__DENIA_LOCAL_TOKEN__=${JSON.stringify(injection.token)};` +
    `window.__DENIA_PREVIEW_KEY__=${JSON.stringify(injection.previewKey)};` +
    '</script>'
  html = /<\/head>/i.test(html)
    ? html.replace(/<\/head>/i, `${script}</head>`)
    : script + html
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-cache',
    'content-length': Buffer.byteLength(html),
    'content-security-policy': contentSecurityPolicy(req, html),
    'set-cookie': localTokenCookie(injection.token),
    'x-content-type-options': 'nosniff',
  })
  res.end(html)
}

/**
 * Stream one entity, preferring the precompressed sidecar when present.
 *
 * Headers are written only once the file descriptor is open, so an open
 * failure (the stat/open race, a permission change, a vanished sidecar) still
 * gets a real 404/500 instead of a half-finished 200. Errors after the headers
 * are out destroy the response: a truncated body is preferable to an uncaught
 * stream error that would take the host process down.
 */
function sendEntity(
  req: IncomingMessage,
  res: ServerResponse,
  file: string,
  precompressed: string | null,
  headers: Record<string, string | number>,
  allowSidecarFallback = true,
): void {
  const target = precompressed ?? file
  const stream = fs.createReadStream(target)
  res.once('close', () => stream.destroy())
  stream.once('open', () => {
    res.writeHead(
      200,
      precompressed === null
        ? headers
        : {
            ...headers,
            'content-encoding': precompressed.endsWith('.br') ? 'br' : 'gzip',
            vary: 'Accept-Encoding',
          },
    )
    if (req.method === 'HEAD') {
      res.end()
      stream.destroy()
      return
    }
    stream.pipe(res)
  })
  stream.once('error', (error) => {
    // The client is already gone (or the response finished): the close handler
    // destroyed this stream, so there is no response left to answer and no
    // reason to open a second one.
    if (res.destroyed || res.writableEnded) {
      stream.destroy()
      return
    }
    if (res.headersSent) {
      // Mid-stream failure: terminate the connection so the client sees an
      // incomplete transfer rather than a silent, corrupt success.
      res.destroy()
      return
    }
    if (allowSidecarFallback && precompressed !== null) {
      // The sidecar vanished between stat and open. The original entity is the
      // same bytes once decoded, so serve it without a content-encoding.
      sendEntity(req, res, file, null, headers, false)
      return
    }
    const missing = isMissingFileError(error)
    res.writeHead(missing ? 404 : 500, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
    })
    res.end(missing ? 'not found' : 'read failed')
  })
}

function statFile(file: string): fs.Stats | null {
  try {
    return fs.statSync(file)
  } catch {
    return null
  }
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function isMissingFileError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR'
}

/**
 * CSP for an HTML document.
 *
 * Everything defaults to the same origin. The console's only external request
 * is the models.dev metadata catalog; remote Markdown images may use http(s);
 * images and generated artwork also use `data:`/`blob:`. Styles need
 * `unsafe-inline` because React renders dynamic inline `style` attributes.
 * Scripts never get `unsafe-inline` (or `unsafe-eval`): the inline bootstrap
 * snippets are whitelisted by content hash.
 */
function contentSecurityPolicy(req: IncomingMessage, html: string): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", ...inlineScriptHashes(html)].join(' '),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: http: https:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    ["connect-src 'self'", MODEL_META_ORIGIN, ...websocketOrigins(req)].join(' '),
    "frame-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "manifest-src 'self'",
  ].join('; ')
}

/**
 * Hash every inline script body so `script-src` can allow exactly the build's
 * self-heal snippet and the per-process token bootstrap, nothing else.
 *
 * The HTML parser normalizes CRLF/CR to LF before the script text reaches the
 * CSP check (Windows builds ship index.html with CRLF), so the hash must be
 * computed over the normalized text — hashing the raw file bytes silently
 * breaks the build's inline snippet while the page still renders.
 */
function inlineScriptHashes(html: string): string[] {
  const hashes = new Set<string>()
  const pattern = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
  for (const match of html.matchAll(pattern)) {
    const attributes = match[1] ?? ''
    // External scripts are already covered by 'self'.
    if (/\bsrc\s*=/i.test(attributes)) continue
    const body = (match[2] ?? '').replace(/\r\n?/g, '\n')
    if (body === '') continue
    const digest = crypto.createHash('sha256').update(body, 'utf8').digest('base64')
    hashes.add(`'sha256-${digest}'`)
  }
  return [...hashes]
}

/**
 * Terminal WebSockets connect to `ws(s)://<same host>`, which `'self'` does
 * not consistently cover across browsers. The Host value is echoed into a
 * response header, so accept only a conservative host:port alphabet.
 */
function websocketOrigins(req: IncomingMessage): string[] {
  const host = req.headers.host
  if (typeof host !== 'string' || !/^[a-z0-9.\-:[\]]+$/i.test(host)) return []
  return [`ws://${host}`, `wss://${host}`]
}

/**
 * 选一个可用的预压缩实体路径。
 *
 * 只有文本类产物会带旁挂文件（图片/字体自身已压缩，再压一遍没有收益），
 * 所以缺少旁挂文件是常态而不是错误：那时直接发原文件。
 */
function precompressedFor(req: IncomingMessage, file: string): string | null {
  const accepted = req.headers['accept-encoding'] ?? ''
  const candidates: [string, boolean][] = [
    [`${file}.br`, /\bbr\b/.test(accepted)],
    [`${file}.gz`, /\bgzip\b/.test(accepted)],
  ]
  for (const [candidate, usable] of candidates) {
    if (!usable) continue
    try {
      if (fs.statSync(candidate).isFile()) return candidate
    } catch {
      /* 这个产物没有预压缩变体 */
    }
  }
  return null
}

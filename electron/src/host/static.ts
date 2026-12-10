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
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    // SPA fallback only for extension-less routes; missing assets stay 404.
    if (path.extname(relative) !== '') {
      res.writeHead(404)
      res.end('not found')
      return
    }
    file = path.join(webRoot, 'index.html')
    if (!fs.existsSync(file)) {
      res.writeHead(404)
      res.end('index.html missing')
      return
    }
  }
  // Injected HTML cannot be served from a precompressed sidecar and must not
  // be cached with a stale token; read it as text instead of streaming.
  if (injection && path.basename(file) === 'index.html') {
    serveInjectedIndex(res, file, injection)
    return
  }
  const precompressed = precompressedFor(req, file)
  const target = precompressed ?? file
  res.writeHead(200, {
    'content-type': mimeOf(file),
    'cache-control': file.endsWith('index.html') ? 'no-cache' : 'public, max-age=31536000, immutable',
    ...(precompressed === null
      ? {}
      : { 'content-encoding': precompressed.endsWith('.br') ? 'br' : 'gzip', vary: 'Accept-Encoding' }),
  })
  fs.createReadStream(target).pipe(res)
}

function serveInjectedIndex(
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
    'set-cookie': localTokenCookie(injection.token),
    'x-content-type-options': 'nosniff',
  })
  res.end(html)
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

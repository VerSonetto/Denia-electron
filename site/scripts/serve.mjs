// 官网静态服务:只读站点目录,给本地预览与截图脚本一个稳定地址。
//   node site/scripts/serve.mjs [端口]
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const port = Number(process.argv[2] ?? process.env.SITE_PORT ?? 4400)

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
}

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`)
  let target = decodeURIComponent(url.pathname)
  if (target.endsWith('/')) target += 'index.html'
  const full = path.resolve(root, `.${target}`)
  // 越界路径一律拒绝:这个服务只用于站点目录本身。
  if (!full.startsWith(root + path.sep) && full !== path.join(root, 'index.html')) {
    response.writeHead(403).end('forbidden')
    return
  }
  fs.readFile(full, (error, body) => {
    if (error) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found')
      return
    }
    response.writeHead(200, {
      'content-type': TYPES[path.extname(full).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    })
    response.end(body)
  })
})

server.listen(port, '127.0.0.1', () => {
  console.log(`[site] http://127.0.0.1:${port}/ (root: ${root})`)
})

import { defineConfig, loadEnv } from 'vite'
import type { Plugin } from 'vite'

// This file runs in Node, but the web tsconfig intentionally excludes Node
// globals; declare only the slice used here.
declare const process: { env: Record<string, string | undefined> }

/**
 * Vite 通常比宿主先就绪。重开 dev 时,仍开着的 5173 页面会立刻请求 /api,
 * 代理拿不到 43655 就刷一屏 ECONNREFUSED 堆栈。这里在代理前等宿主监听:
 * 正常首个请求探测一次即放行;宿主迟迟没起来则最多等 10s,再回 503。
 */
function apiHostGate(apiTarget: string): Plugin {
  const base = apiTarget.replace(/\/+$/, '')
  let ready = false
  let probe: Promise<boolean> | null = null

  const hostUp = (): Promise<boolean> => {
    if (ready) return Promise.resolve(true)
    probe ??= fetch(`${base}/`, { signal: AbortSignal.timeout(800) })
      .then(() => {
        ready = true
        return true
      })
      .catch(() => false)
      .finally(() => {
        probe = null
      })
    return probe
  }

  return {
    name: 'denia-api-host-gate',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = 'url' in req && typeof req.url === 'string' ? req.url : ''
        if (!/^\/api(?:\/|\?|$)/.test(url)) {
          next()
          return
        }
        void (async () => {
          const deadline = Date.now() + 10_000
          while (!ready) {
            if (Date.now() >= deadline) break
            if (await hostUp()) break
            if (res.destroyed || res.writableEnded) return
            await new Promise((resolve) => setTimeout(resolve, 150))
          }
          if (!ready) {
            res.statusCode = 503
            res.setHeader('content-type', 'application/json')
            res.end(JSON.stringify({
              error: { code: 'host-not-ready', message: 'Denia host is not listening yet' },
            }))
            return
          }
          next()
        })()
      })
    },
  }
}

/**
 * 开发服务器:控制台用相对路径 /api 访问服务端。
 * 生产环境由服务端同源提供,开发时若不代理,/api 会落到 Vite 的 SPA 回退返回 index.html。
 * 端口与代理目标可由 DENIA_VITE_PORT / DENIA_API_URL 覆盖;`npm run dev`
 * (electron/scripts/dev.mjs) 会注入与宿主一致的值。
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'DENIA_')
  const apiTarget =
    process.env.DENIA_API_URL?.trim() ||
    env.DENIA_API_URL?.trim() ||
    'http://127.0.0.1:43655'
  const port = Number(process.env.DENIA_VITE_PORT || env.DENIA_VITE_PORT || 5173)
  return {
    plugins: [apiHostGate(apiTarget)],
    server: {
      port,
      strictPort: true,
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          ws: true,
        },
      },
    },
  }
})
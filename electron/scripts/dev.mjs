// Dev launcher: Vite serves the console with HMR. The Electron main/preload
// bundles are rebuilt when electron/src changes, then Electron restarts.
// web/public files are not Vite modules, so those changes restart Electron too.
// `npm start`/packaged builds still serve web/dist.

import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { copyFileSync, existsSync, mkdirSync, watch } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const electronRoot = path.resolve(import.meta.dirname, '..')
const webRoot = path.resolve(electronRoot, '..', 'web')
const API_PORT = Number(process.env.DENIA_PORT ?? 43655)
const VITE_PORT = Number(process.env.DENIA_VITE_PORT ?? 5173)
const apiUrl = process.env.DENIA_API_URL?.trim() || `http://127.0.0.1:${API_PORT}`
const externalWebUrl = process.env.DENIA_WEB_URL?.trim()
const viteUrl = `http://127.0.0.1:${VITE_PORT}`

let vite = null
let electronChild = null
let shuttingDown = false
let booted = false
let restarting = false
let restartTimer = null
let buildTimer = null
let building = false
let rebuildQueued = false
const watchers = []

function stop(child) {
  if (!child || child.exitCode !== null) return
  child.kill()
  // Vite/Electron normally exit on SIGTERM; force the direct child if not.
  setTimeout(() => {
    if (child.exitCode === null) child.kill('SIGKILL')
  }, 2000).unref()
}

function closeResources() {
  clearTimeout(restartTimer)
  clearTimeout(buildTimer)
  for (const watcher of watchers) {
    try {
      watcher.close()
    } catch {
      // The process is exiting; a watcher may already be closed.
    }
  }
  watchers.length = 0
}

function shutdown(code) {
  if (shuttingDown) return
  shuttingDown = true
  closeResources()
  stop(vite)
  stop(electronChild)
  process.exit(code)
}

async function portAvailable(port) {
  return await new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => server.close(() => resolve(true)))
    server.listen(port, '127.0.0.1')
  })
}

async function startVite() {
  const bin = path.join(webRoot, 'node_modules', 'vite', 'bin', 'vite.js')
  if (!existsSync(bin)) {
    throw new Error(`Vite 未安装:先在 web/ 执行 pnpm install(${bin})`)
  }
  const child = spawn(
    process.execPath,
    [bin, '--host', '127.0.0.1', '--port', String(VITE_PORT), '--strictPort'],
    {
      cwd: webRoot,
      stdio: 'inherit',
      env: { ...process.env, DENIA_API_URL: apiUrl },
    },
  )
  child.on('exit', (code, signal) => {
    if (shuttingDown) return
    console.error(`[dev] Vite 已退出 (${code ?? signal ?? 'unknown'})`)
    shutdown(code ?? 1)
  })
  return child
}

async function waitForVite(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (vite === null || vite.exitCode !== null) {
      throw new Error('Vite 启动失败;请检查端口占用或上方日志')
    }
    try {
      const response = await fetch(viteUrl, { signal: AbortSignal.timeout(1000) })
      // 任何 HTTP 响应都说明监听已就绪;404 也优于继续等。
      if (response.status > 0) return
    } catch {
      // 还没起来:继续轮询。
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error(`等待 Vite 超时:${viteUrl}`)
}

async function buildHost() {
  mkdirSync(path.join(electronRoot, 'dist'), { recursive: true })
  await build({
    entryPoints: [path.join(electronRoot, 'src/main.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: path.join(electronRoot, 'dist/main.js'),
    external: [
      'electron',
      '@zhizhuodemao/patchright',
      '@lydell/node-pty',
      'ws',
      // Keep native canvas bindings external, matching the production build.
      '@napi-rs/canvas',
      '@napi-rs/canvas*',
    ],
    sourcemap: true,
    logLevel: 'info',
    banner: {
      js: "import { createRequire as __deniaCreateRequire } from 'node:module'; const require = __deniaCreateRequire(import.meta.url);",
    },
  })
  // grep 的 worker 是独立入口，主 bundle 不内联它。dev 也要产出，否则
  // grep-pool 会回退到 .ts worker 并退化为主线程扫描。
  await build({
    entryPoints: [path.join(electronRoot, 'src/tools/grep-worker.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    outfile: path.join(electronRoot, 'dist/grep-worker.js'),
    logLevel: 'info',
  })
  await build({
    entryPoints: ['preload.ts', 'pet-preload.ts'].map((file) => path.join(electronRoot, 'src', file)),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outdir: path.join(electronRoot, 'dist'),
    outExtension: { '.js': '.cjs' },
    external: ['electron'],
    logLevel: 'info',
  })
  // 启动占位页与 main.js 同目录,由 file:// 直接加载。
  copyFileSync(
    path.join(electronRoot, 'src/splash.html'),
    path.join(electronRoot, 'dist/splash.html'),
  )
}

function launchElectron() {
  const electron = require('electron')
  const webUrl = externalWebUrl ?? viteUrl
  const userDataDir = process.env.DENIA_USER_DATA_DIR?.trim()
  const child = spawn(electron, userDataDir ? ['.', `--user-data-dir=${userDataDir}`] : ['.'], {
    cwd: electronRoot,
    stdio: 'inherit',
    env: { ...process.env, DENIA_WEB_URL: webUrl, DENIA_API_URL: apiUrl },
  })
  electronChild = child
  child.on('exit', (code) => {
    if (electronChild === child) electronChild = null
    if (shuttingDown || restarting) return
    // Closing the app is the dev session's exit gesture.
    shutdown(code ?? 0)
  })
  child.on('error', (error) => {
    console.error(`[dev] Electron 启动失败:${error.message}`)
    if (!restarting) shutdown(1)
  })
}

function scheduleRestart(reason) {
  if (!booted || shuttingDown) return
  clearTimeout(restartTimer)
  restartTimer = setTimeout(() => {
    void restartElectron(reason)
  }, 180)
}

async function restartElectron(reason) {
  if (shuttingDown || !electronChild || restarting) return
  restarting = true
  const previous = electronChild
  electronChild = null
  console.log(`[dev] ${reason};重启 Electron…`)
  await new Promise((resolve) => {
    if (previous.exitCode !== null) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      previous.kill('SIGKILL')
      resolve()
    }, 3000)
    timer.unref?.()
    previous.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    previous.kill()
  })
  // The fixed host port is released asynchronously after the child exits.
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (await portAvailable(API_PORT)) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  restarting = false
  if (shuttingDown) return
  launchElectron()
}

function scheduleHostBuild() {
  if (shuttingDown) return
  clearTimeout(buildTimer)
  buildTimer = setTimeout(() => {
    void rebuildHost()
  }, 120)
}

async function rebuildHost() {
  if (building) {
    rebuildQueued = true
    return
  }
  building = true
  try {
    await buildHost()
    scheduleRestart('主进程/preload 已更新')
  } catch (error) {
    console.error(`[dev] 构建失败;继续使用当前运行版本:${error instanceof Error ? error.message : String(error)}`)
  } finally {
    building = false
    if (rebuildQueued) {
      rebuildQueued = false
      scheduleHostBuild()
    }
  }
}

function watchHostSources() {
  try {
    watchers.push(watch(path.join(electronRoot, 'src'), { recursive: true }, () => scheduleHostBuild()))
    console.log('[dev] 监听 electron/src;主进程/preload 改动会重建并重启')
  } catch (error) {
    console.warn('[dev] 监听 electron/src 失败:', error instanceof Error ? error.message : String(error))
  }
}

function watchPublic() {
  const dir = path.join(webRoot, 'public')
  if (!existsSync(dir)) return
  let timer = null
  const changed = () => {
    clearTimeout(timer)
    timer = setTimeout(() => scheduleRestart('web/public 资源已更新'), 200)
  }
  try {
    watchers.push(watch(dir, { recursive: true }, changed))
    console.log('[dev] 监听 web/public;静态资源改动会重启 Electron')
  } catch (error) {
    // Some platforms cannot watch recursively; cover the desktop-pet assets explicitly.
    console.warn('[dev] 递归监听 web/public 不可用:', error instanceof Error ? error.message : String(error))
    for (const target of [dir, path.join(dir, 'desktop-pet')]) {
      try {
        watchers.push(watch(target, changed))
      } catch {
        // A missing optional directory is not a startup failure.
      }
    }
  }
}

async function main() {
  if (!Number.isInteger(API_PORT) || API_PORT <= 0) {
    throw new Error(`DENIA_PORT 必须是固定端口,当前为 ${process.env.DENIA_PORT ?? API_PORT}`)
  }
  if (!Number.isInteger(VITE_PORT) || VITE_PORT <= 0) {
    throw new Error(`DENIA_VITE_PORT 必须是固定端口,当前为 ${process.env.DENIA_VITE_PORT ?? VITE_PORT}`)
  }
  if (!(await portAvailable(API_PORT))) {
    throw new Error(
      `端口 ${API_PORT} 已被占用(可能已有一个 Denia 在运行)。请先关闭它,或用 DENIA_PORT=其他端口 npm run dev。`,
    )
  }

  if (!externalWebUrl) {
    console.log(`[dev] Vite ${viteUrl}  →  /api ${apiUrl}`)
    vite = await startVite()
  } else {
    console.log(`[dev] 使用已有前端地址 ${externalWebUrl}`)
  }

  await buildHost()
  booted = true
  if (!externalWebUrl) await waitForVite()

  watchHostSources()
  watchPublic()
  launchElectron()
  console.log('[dev] web/src 走 Vite HMR;主进程/preload/web/public 变更会重建并重启 Electron')
}

const invokedDirectly = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (invokedDirectly) {
  process.on('SIGINT', () => shutdown(0))
  process.on('SIGTERM', () => shutdown(0))
  main().catch((error) => {
    console.error(`[dev] 启动失败:${error instanceof Error ? error.message : String(error)}`)
    shutdown(1)
  })
}

export { buildHost }

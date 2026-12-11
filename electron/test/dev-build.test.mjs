// dev 启动器也必须产出 grep worker：否则 grep-pool 会回退到 .ts worker，
// 开发时还会退化为主线程扫描。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

import { buildHost } from '../scripts/dev.mjs'

const electronRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const workerPath = path.join(electronRoot, 'dist', 'grep-worker.js')

test('dev 构建产出 dist/grep-worker.js', async () => {
  fs.rmSync(workerPath, { force: true })
  await buildHost()
  assert.ok(fs.existsSync(workerPath), 'dev 构建后应存在 dist/grep-worker.js')
  const source = fs.readFileSync(workerPath, 'utf8')
  assert.match(source, /postMessage/, 'worker 应包含消息通道代码')
  assert.ok(fs.existsSync(path.join(electronRoot, 'dist', 'main.js')), 'dev 构建仍应产出主进程 bundle')
})

test('dev 构建的 grep worker 能实际执行扫描', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-grep-worker-'))
  const file = path.join(dir, 'a.txt')
  fs.writeFileSync(file, 'alpha\nneedle here\n')

  const worker = new Worker(pathToFileURL(workerPath), { execArgv: [] })
  try {
    const reply = await new Promise((resolve, reject) => {
      worker.once('message', resolve)
      worker.once('error', reject)
      worker.postMessage({
        id: 1,
        files: [file],
        plan: { source: 'needle', flags: '', literal: 'needle', pure: 'needle', ignoreCase: false },
        maxHits: 10,
      })
    })
    assert.deepEqual(reply.files, [{ scanned: true, hits: [{ line: 2, text: 'needle here' }] }])
  } finally {
    await worker.terminate()
  }
})

// 更新安装包必须 fail closed：缺少摘要/校验文件、校验文件拉取失败或哈希
// 不匹配时都不允许启动安装器；校验通过才执行。

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { Updater } from '../src/host/update.ts'

const INSTALLER = 'Denia-v0.9.3-windows-x64-setup.exe'
const PAYLOAD = Buffer.from('denia fake installer payload')
const PAYLOAD_SHA = crypto.createHash('sha256').update(PAYLOAD).digest('hex')
const INSTALLER_URL = `https://github.com/example/denia/releases/download/v0.9.3/${INSTALLER}`
const CHECKSUMS_URL = 'https://github.com/example/denia/releases/download/v0.9.3/SHA256SUMS.txt'

interface FakeAsset {
  name: string
  size: number
  browser_download_url: string
  digest?: string | null
}

interface ReleaseState {
  digest: string | null
  /** null 表示发布里没有 SHA256SUMS.txt。 */
  checksums: string | null
  checksumStatus?: number
  checksumThrows?: boolean
}

function fakeRelease(state: ReleaseState): unknown[] {
  const assets: FakeAsset[] = [
    {
      name: INSTALLER,
      size: PAYLOAD.byteLength,
      browser_download_url: INSTALLER_URL,
      digest: state.digest,
    },
  ]
  if (state.checksums !== null) {
    assets.push({
      name: 'SHA256SUMS.txt',
      size: Buffer.byteLength(state.checksums),
      browser_download_url: CHECKSUMS_URL,
    })
  }
  return [
    {
      tag_name: 'v0.9.3',
      name: 'v0.9.3',
      body: '',
      html_url: 'https://github.com/example/denia/releases/tag/v0.9.3',
      published_at: null,
      draft: false,
      prerelease: false,
      assets,
    },
  ]
}

/** 用一个可变的 state 冒充 GitHub API 与 release 资产。 */
function installFetchMock(readState: () => ReleaseState): () => void {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: unknown) => {
    const url = String(input)
    const state = readState()
    if (url.startsWith('https://api.github.com/')) {
      return new Response(JSON.stringify(fakeRelease(state)), { status: 200 })
    }
    if (url === INSTALLER_URL) {
      return new Response(PAYLOAD, { status: 200 })
    }
    if (url === CHECKSUMS_URL) {
      if (state.checksumThrows) throw new Error('network down')
      if (state.checksumStatus !== undefined && state.checksumStatus !== 200) {
        return new Response('nope', { status: state.checksumStatus })
      }
      return new Response(state.checksums ?? '', { status: 200 })
    }
    return new Response('not found', { status: 404 })
  }) as typeof fetch
  return () => {
    globalThis.fetch = original
  }
}

interface Harness {
  updater: Updater
  downloadDir: string
  launched: Array<{ file: string; args: string[] }>
  restored: () => void
}

function harness(state: ReleaseState): Harness {
  const launched: Array<{ file: string; args: string[] }> = []
  const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-update-test-'))
  const updater = new Updater({
    currentVersion: '0.9.2',
    repository: 'example/denia',
    downloadDir,
    platform: 'win32',
    launch: (file, args) => launched.push({ file, args }),
  })
  return { updater, downloadDir, launched, restored: installFetchMock(() => state) }
}

function installerPath(downloadDir: string): string {
  return path.join(downloadDir, INSTALLER)
}

test('digest 匹配时执行安装器', async () => {
  const state: ReleaseState = { digest: `sha256:${PAYLOAD_SHA}`, checksums: null }
  const h = harness(state)
  try {
    const status = await h.updater.install('0.9.3')
    assert.equal(status.phase, 'launched')
    assert.equal(h.launched.length, 1)
    assert.equal(path.basename(h.launched[0]!.file), INSTALLER)
    assert.deepEqual(h.launched[0]!.args, ['--updated', '/S', '--force-run'])
    assert.equal(fs.existsSync(installerPath(h.downloadDir)), true)
  } finally {
    h.restored()
  }
})

test('缺少 digest 且没有 SHA256SUMS.txt 时拒绝安装，并可重试', async () => {
  const state: ReleaseState = { digest: null, checksums: null }
  const h = harness(state)
  try {
    await assert.rejects(() => h.updater.install('0.9.3'), /缺少 SHA256 校验信息/)
    assert.equal(h.launched.length, 0, '未校验的安装包不得执行')
    assert.equal(h.updater.status().phase, 'failed')
    assert.equal(fs.existsSync(installerPath(h.downloadDir)), false, '校验失败后应删除下载文件')

    // 补上校验文件后同一次会话仍可重试安装。
    state.checksums = `${PAYLOAD_SHA}  ${INSTALLER}\n`
    const retried = await h.updater.install('0.9.3')
    assert.equal(retried.phase, 'launched')
    assert.equal(h.launched.length, 1)
  } finally {
    h.restored()
  }
})

test('SHA256SUMS.txt 拉取抛错时拒绝安装', async () => {
  const state: ReleaseState = {
    digest: null,
    checksums: `${PAYLOAD_SHA}  ${INSTALLER}\n`,
    checksumThrows: true,
  }
  const h = harness(state)
  try {
    await assert.rejects(() => h.updater.install('0.9.3'), /获取安装包校验文件失败/)
    assert.equal(h.launched.length, 0)
    assert.equal(fs.existsSync(installerPath(h.downloadDir)), false)
  } finally {
    h.restored()
  }
})

test('SHA256SUMS.txt 返回错误状态时拒绝安装', async () => {
  const state: ReleaseState = {
    digest: null,
    checksums: `${PAYLOAD_SHA}  ${INSTALLER}\n`,
    checksumStatus: 503,
  }
  const h = harness(state)
  try {
    await assert.rejects(() => h.updater.install('0.9.3'), /获取安装包校验文件失败（HTTP 503）/)
    assert.equal(h.launched.length, 0)
    assert.equal(fs.existsSync(installerPath(h.downloadDir)), false)
  } finally {
    h.restored()
  }
})

test('SHA256SUMS.txt 中的哈希不匹配时拒绝安装', async () => {
  const state: ReleaseState = {
    digest: null,
    checksums: `${'0'.repeat(64)}  ${INSTALLER}\n`,
  }
  const h = harness(state)
  try {
    await assert.rejects(() => h.updater.install('0.9.3'), /SHA256 与 SHA256SUMS\.txt 不一致/)
    assert.equal(h.launched.length, 0)
    assert.equal(fs.existsSync(installerPath(h.downloadDir)), false)
  } finally {
    h.restored()
  }
})

test('SHA256SUMS.txt 缺少该安装包条目时拒绝安装', async () => {
  const state: ReleaseState = {
    digest: null,
    checksums: `${PAYLOAD_SHA}  other-installer.exe\n`,
  }
  const h = harness(state)
  try {
    await assert.rejects(() => h.updater.install('0.9.3'), /没有该安装包的校验值/)
    assert.equal(h.launched.length, 0)
    assert.equal(fs.existsSync(installerPath(h.downloadDir)), false)
  } finally {
    h.restored()
  }
})

test('asset.digest 与下载内容不一致时拒绝安装', async () => {
  const state: ReleaseState = { digest: `sha256:${'1'.repeat(64)}`, checksums: null }
  const h = harness(state)
  try {
    await assert.rejects(() => h.updater.install('0.9.3'), /摘要与发布记录不一致/)
    assert.equal(h.launched.length, 0)
    assert.equal(fs.existsSync(installerPath(h.downloadDir)), false)
  } finally {
    h.restored()
  }
})

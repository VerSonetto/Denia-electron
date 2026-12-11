// Fetch the official cloudflared binary for the current build platform and put
// it in electron/resources/cloudflared so the packaged app starts public access
// without a runtime download. Optional: if the download fails, packaging still
// proceeds and the host falls back to its runtime download path.
//
// The version and SHA256 digests are pinned. A download that does not match is
// discarded and never packaged. Keep this list in sync with
// src/host/quick-tunnel.ts (CLOUDFLARED_VERSION / CLOUDFLARED_SHA256).
//
// Set DENIA_CLOUDFLARED_MIRROR to a prefix that mirrors the pinned GitHub
// release assets, e.g. https://gh-proxy.com/https://github.com/cloudflare/cloudflared/releases/download/2026.12.0

import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'

const CLOUDFLARED_VERSION = '2026.12.0'
const CLOUDFLARED_SHA256 = {
  'cloudflared-windows-amd64.exe': 'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba',
  'cloudflared-windows-386.exe': '77b5d4ca359c6672b8a4904777cdb073f868cad23c52d5bedf7d245ed545e7c4',
  'cloudflared-darwin-amd64.tgz': '09d1bf18ac1659e14d008e4111be2e312b0227173ace39f96219c8e1fa3bf5a7',
  'cloudflared-darwin-arm64.tgz': '898c3fbb9660b56c1badc03e9cb978e9c503c206dc9ce611126da681de726d60',
  'cloudflared-linux-amd64': '55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef',
  'cloudflared-linux-arm64': '113022beb797eb4bb1fa4a32f451aac7ea013dbfad1a55ee22b59c424bf2d373',
  'cloudflared-linux-386': '91f85383f7e22e59c0dd0ff6cbb5063bb4784c34cb9905c4aa5b76cd82205a7c',
}

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const outputDir = path.resolve(here, '..', 'resources', 'cloudflared')
const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'ia32' ? '386' : 'amd64'
const name = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
const target = path.join(outputDir, name)

const asset = process.platform === 'win32'
  ? `cloudflared-windows-${arch}.exe`
  : process.platform === 'darwin'
    ? `cloudflared-darwin-${arch}.tgz`
    : `cloudflared-linux-${arch}`
const expectedSha256 = CLOUDFLARED_SHA256[asset]
const base = process.env.DENIA_CLOUDFLARED_MIRROR?.trim()
  || `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}`
const url = `${base.replace(/\/+$/, '')}/${asset}`

if (fs.existsSync(target)) {
  console.log(`[fetch-cloudflared] already present: ${target}`)
  process.exit(0)
}

if (!expectedSha256) {
  console.warn(`[fetch-cloudflared] no pinned SHA256 for ${asset}; skipping bundled download`)
  console.warn('[fetch-cloudflared] the app will try to download cloudflared at runtime')
  process.exit(0)
}

await fsp.mkdir(outputDir, { recursive: true })
const temp = `${target}.download`

try {
  console.log(`[fetch-cloudflared] downloading cloudflared ${CLOUDFLARED_VERSION}: ${url}`)
  const response = await fetch(url, {
    redirect: 'follow',
    headers: { 'user-agent': 'denia-build' },
    signal: AbortSignal.timeout(240_000),
  })
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`)
  const hash = crypto.createHash('sha256')
  const file = await fsp.open(temp, 'w', 0o600)
  try {
    for await (const chunk of Readable.fromWeb(response.body)) {
      hash.update(chunk)
      await file.write(chunk)
    }
  } finally {
    await file.close()
  }
  const stat = await fsp.stat(temp)
  if (stat.size < 1_000_000) throw new Error(`downloaded file is too small (${stat.size} bytes)`)
  const actualSha256 = hash.digest('hex')
  if (actualSha256 !== expectedSha256) {
    throw new Error(`SHA256 mismatch for ${asset}: expected ${expectedSha256}, got ${actualSha256}`)
  }

  if (process.platform === 'darwin') {
    await new Promise((resolve, reject) => {
      const tar = spawn('tar', ['-xzf', temp, '-C', outputDir], { stdio: 'inherit' })
      tar.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`tar exited ${code}`))))
      tar.once('error', reject)
    })
    await fsp.rm(temp, { force: true })
  } else {
    await fsp.rename(temp, target)
  }
  await fsp.chmod(target, 0o755)
  console.log(`[fetch-cloudflared] saved ${target}`)
} catch (error) {
  await fsp.rm(temp, { force: true }).catch(() => {})
  console.warn(`[fetch-cloudflared] skipped: ${error instanceof Error ? error.message : String(error)}`)
  console.warn('[fetch-cloudflared] the app will try to download cloudflared at runtime')
}

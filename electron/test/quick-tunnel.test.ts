import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  CLOUDFLARED_VERSION,
  QuickTunnel,
  downloadCloudflared,
  expectedCloudflaredDigest,
  parseQuickTunnelUrl,
  tunnelLogIndicatesDead,
} from '../src/host/quick-tunnel.ts'

test('解析 cloudflared 的快速隧道地址', () => {
  const log = [
    '2026-11-26T15:29:12Z INF +--------------------------------------------------------------------------------------------+',
    '2026-11-26T15:29:12Z INF |  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |',
    '2026-11-26T15:29:12Z INF |  https://interactive-phones-assured-hurricane.trycloudflare.com                            |',
    '2026-11-26T15:29:12Z INF +--------------------------------------------------------------------------------------------+',
  ].join('\n')
  assert.equal(
    parseQuickTunnelUrl(log),
    'https://interactive-phones-assured-hurricane.trycloudflare.com',
  )
  assert.equal(parseQuickTunnelUrl('no url here'), null)
  assert.equal(parseQuickTunnelUrl('https://example.com'), null)
})

test('没有状态文件时报告 idle，且不误报公网地址', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-quick-tunnel-'))
  const tunnel = new QuickTunnel({
    home,
    targetPort: () => 0,
    serverId: () => 'server-1',
  })
  const status = tunnel.status()
  assert.equal(status.state, 'idle')
  assert.equal(status.url, null)
  assert.equal(status.pid, null)
  assert.equal(status.targetPort, null)
})

test('未启动监听时 start 明确失败', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-quick-tunnel-'))
  const tunnel = new QuickTunnel({
    home,
    targetPort: () => 0,
    serverId: () => 'server-1',
  })
  await assert.rejects(() => tunnel.start(), /远程监听尚未启动/)
})


test('Cloudflare 删除快速隧道后能从日志识别', () => {
  assert.equal(
    tunnelLogIndicatesDead('INF Registered tunnel connection connIndex=0'),
    false,
  )
  assert.equal(
    tunnelLogIndicatesDead([
      'INF Registered tunnel connection connIndex=0',
      'ERR Register tunnel error from server side error="Unauthorized: Tunnel not found"',
      'INF Retrying connection in up to 32s',
    ].join('\n')),
    true,
  )
  // It recovered after the error: a later registration line wins.
  assert.equal(
    tunnelLogIndicatesDead([
      'ERR Register tunnel error from server side error="Unauthorized: Tunnel not found"',
      'INF Registered tunnel connection connIndex=0',
    ].join('\n')),
    false,
  )
})

test('cloudflared 运行时下载固定版本并按平台校验摘要', () => {
  assert.match(CLOUDFLARED_VERSION, /^\d{4}\.\d+\.\d+$/)
  assert.equal(
    expectedCloudflaredDigest('cloudflared-windows-amd64.exe'),
    'd0e5ea55d46d0d28e5b55029f5a960b08751594634eb75e43652aeeb0082bcba',
  )
  assert.match(expectedCloudflaredDigest('cloudflared-linux-amd64') ?? '', /^[a-f0-9]{64}$/)
  // 官方没有 Windows arm64 资产：没有固定摘要就必须拒绝下载。
  assert.equal(expectedCloudflaredDigest('cloudflared-windows-arm64.exe'), null)
})

const DOWNLOAD_PAYLOAD = crypto.randomBytes(1_000_000)
const DOWNLOAD_SHA = crypto.createHash('sha256').update(DOWNLOAD_PAYLOAD).digest('hex')

function downloadTarget(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-cloudflared-'))
  return path.join(dir, 'cloudflared.exe')
}

test('cloudflared 下载摘要匹配后才落盘', async () => {
  const target = downloadTarget()
  await downloadCloudflared(
    'https://example.test/cloudflared.exe',
    target,
    DOWNLOAD_SHA,
    async () => new Response(DOWNLOAD_PAYLOAD),
  )
  assert.deepEqual(fs.readFileSync(target), DOWNLOAD_PAYLOAD)
  assert.equal(fs.existsSync(`${target}.download`), false)
})

test('cloudflared 下载摘要不匹配时删除文件并拒绝', async () => {
  const target = downloadTarget()
  await assert.rejects(
    () => downloadCloudflared(
      'https://example.test/cloudflared.exe',
      target,
      '0'.repeat(64),
      async () => new Response(DOWNLOAD_PAYLOAD),
    ),
    /SHA256 与固定摘要不一致/,
  )
  assert.equal(fs.existsSync(target), false)
  assert.equal(fs.existsSync(`${target}.download`), false)
})

test('cloudflared 下载失败时不留下可执行文件', async () => {
  const target = downloadTarget()
  await assert.rejects(
    () => downloadCloudflared(
      'https://example.test/cloudflared.exe',
      target,
      DOWNLOAD_SHA,
      async () => new Response('nope', { status: 503 }),
    ),
    /下载 cloudflared 失败（HTTP 503）/,
  )
  assert.equal(fs.existsSync(target), false)
  assert.equal(fs.existsSync(`${target}.download`), false)
})

test('cloudflared 只接受 HTTPS 下载地址', async () => {
  await assert.rejects(
    () => downloadCloudflared('http://example.test/cloudflared.exe', downloadTarget(), DOWNLOAD_SHA),
    /必须是 HTTPS/,
  )
})

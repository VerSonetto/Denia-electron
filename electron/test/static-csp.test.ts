// Static delivery regressions:
//   1. HTML documents carry a real CSP: inline bootstrap scripts are allowed by
//      sha256 hash, scripts never fall back to unsafe-inline/unsafe-eval, and
//      assets (or API responses) stay header-free.
//   2. A file that disappears between stat and open, or a read stream that
//      fails after the headers are out, is answered without an uncaught stream
//      error taking the host process down.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import test from 'node:test'
import { PassThrough } from 'node:stream'

import { rawFetch } from './helpers/host-auth.ts'
import { startSecureHost, tempDir } from './helpers/security-host.ts'

type ReadStreamFactory = (
  file: fs.PathLike,
  options?: Parameters<typeof fs.createReadStream>[1],
) => fs.ReadStream
/** node:fs exports a mutable CommonJS object; tests swap the stream factory. */
const patchableFs = fs as unknown as { createReadStream: ReadStreamFactory }

const INDEX = '<!doctype html><html><head><script>window.__SELF_HEAL__=1</script></head><body><div id="root"></div></body></html>'

function sha256(body: string): string {
  return `'sha256-${crypto.createHash('sha256').update(body, 'utf8').digest('base64')}'`
}

function inlineScripts(html: string): string[] {
  const bodies: string[] = []
  const pattern = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi
  for (const match of html.matchAll(pattern)) {
    if (/\bsrc\s*=/i.test(match[1] ?? '')) continue
    const body = match[2] ?? ''
    if (body !== '') bodies.push(body)
  }
  return bodies
}

function directive(csp: string, name: string): string {
  const found = csp
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name} `))
  assert.ok(found, `CSP must include ${name}`)
  return found
}

test('HTML carries a hash-based CSP without unsafe-inline or unsafe-eval scripts', async () => {
  const home = tempDir('denia-static-csp-')
  const host = await startSecureHost(home, { 'index.html': INDEX })
  try {
    const response = await rawFetch(`${host.baseUrl}/`)
    assert.equal(response.status, 200)
    const csp = response.headers.get('content-security-policy')
    assert.ok(csp, 'HTML responses must carry a Content-Security-Policy')
    const html = await response.text()

    assert.match(directive(csp, 'default-src'), /'self'/)
    const scriptSrc = directive(csp, 'script-src')
    assert.match(scriptSrc, /'self'/)
    assert.doesNotMatch(scriptSrc, /'unsafe-inline'/)
    assert.doesNotMatch(csp, /unsafe-eval/)

    // Both the build's inline snippet and the per-process token bootstrap are
    // allowed by hash — and only those bodies are.
    for (const body of inlineScripts(html)) {
      assert.ok(
        scriptSrc.includes(sha256(body)),
        `inline script must be hash-allowlisted: ${body.slice(0, 40)}`,
      )
    }
    assert.ok(html.includes(host.localToken))
    assert.ok(scriptSrc.includes(sha256(`window.__DENIA_LOCAL_TOKEN__=${JSON.stringify(host.localToken)};window.__DENIA_PREVIEW_KEY__=${JSON.stringify(host.previewKey)};`)))

    assert.match(directive(csp, 'style-src'), /'unsafe-inline'/, 'React inline style attributes need style-src-attr inline')
    assert.match(directive(csp, 'connect-src'), /'self'/)
    assert.match(directive(csp, 'connect-src'), /https:\/\/models\.dev/)
    const hostPort = new URL(host.baseUrl).host
    assert.ok(directive(csp, 'connect-src').includes(`ws://${hostPort}`))
    assert.ok(directive(csp, 'connect-src').includes(`wss://${hostPort}`))
    assert.match(directive(csp, 'img-src'), /data:/)
    assert.match(directive(csp, 'img-src'), /https:/)
    assert.match(directive(csp, 'object-src'), /'none'/)
    assert.match(directive(csp, 'base-uri'), /'none'/)
  } finally {
    await host.close()
  }
})

test('remote (non-injected) HTML still gets the CSP that matches its own scripts', async () => {
  const home = tempDir('denia-static-csp-remote-')
  const host = await startSecureHost(home, { 'index.html': INDEX })
  try {
    const response = await rawFetch(`${host.baseUrl}/`, {
      headers: { origin: 'https://example.com' },
    })
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.equal(html.includes(host.localToken), false)
    const csp = response.headers.get('content-security-policy')
    assert.ok(csp)
    assert.ok(directive(csp, 'script-src').includes(sha256('window.__SELF_HEAL__=1')))
  } finally {
    await host.close()
  }
})

test('inline script hashes follow the HTML parser newline normalization', async () => {
  const home = tempDir('denia-static-csp-crlf-')
  // Windows builds ship index.html with CRLF. The HTML parser turns the body
  // into LF before the CSP hash check, so hashing raw file bytes would silently
  // block the build's inline snippet even though the document still renders.
  const crlfPage =
    '<!doctype html>\r\n<html><head><script>\r\nwindow.__CRLF__ = 1\r\n</script></head><body></body></html>'
  const host = await startSecureHost(home, { 'index.html': crlfPage })
  try {
    const response = await rawFetch(`${host.baseUrl}/`)
    assert.equal(response.status, 200)
    const html = await response.text()
    const body = html.match(/<script>([\s\S]*?)<\/script>/)?.[1]
    assert.ok(body && body.includes('\r\n'), 'test fixture must keep CRLF in the body')
    const scriptSrc = directive(response.headers.get('content-security-policy') ?? '', 'script-src')
    assert.ok(scriptSrc.includes(sha256(body.replace(/\r\n?/g, '\n'))))
    assert.equal(
      scriptSrc.includes(sha256(body)),
      false,
      'the raw CRLF hash must not be what the browser is offered',
    )
  } finally {
    await host.close()
  }
})

test('CSP applies to SPA fallback documents and never to non-HTML assets', async () => {
  const home = tempDir('denia-static-csp-assets-')
  const host = await startSecureHost(home, {
    'index.html': INDEX,
    'app.js': 'console.log("denia")',
  })
  try {
    const spa = await rawFetch(`${host.baseUrl}/sessions/example`)
    assert.equal(spa.status, 200)
    assert.ok(spa.headers.get('content-security-policy'))
    assert.match(await spa.text(), /id="root"/)

    const asset = await rawFetch(`${host.baseUrl}/app.js`)
    assert.equal(asset.status, 200)
    assert.equal(asset.headers.get('content-security-policy'), null)
    assert.match(asset.headers.get('content-type') ?? '', /javascript/)
    assert.equal(await asset.text(), 'console.log("denia")')
  } finally {
    await host.close()
  }
})

test('a file deleted between stat and open answers 404 and the host keeps serving', async () => {
  const home = tempDir('denia-static-csp-race-')
  const host = await startSecureHost(home, {
    'index.html': INDEX,
    'race.js': 'console.log("race")',
  })
  const original = fs.createReadStream
  patchableFs.createReadStream = ((file, options) => {
    if (String(file).endsWith('race.js')) fs.rmSync(file, { force: true })
    return original(file, options as never)
  }) as ReadStreamFactory
  try {
    const response = await rawFetch(`${host.baseUrl}/race.js`)
    assert.equal(response.status, 404)

    // The process survived the failed open and still serves the SPA.
    const page = await rawFetch(`${host.baseUrl}/`)
    assert.equal(page.status, 200)
    assert.match(await page.text(), /id="root"/)
  } finally {
    patchableFs.createReadStream = original
    await host.close()
  }
})

test('an open failure before headers answers 500 and the host keeps serving', async () => {
  const home = tempDir('denia-static-csp-open-')
  const host = await startSecureHost(home, {
    'index.html': INDEX,
    'locked.js': 'console.log("locked")',
  })
  const original = fs.createReadStream
  patchableFs.createReadStream = ((file, options) => {
    if (!String(file).endsWith('locked.js')) return original(file, options as never)
    const fake = new PassThrough()
    process.nextTick(() => {
      fake.destroy(Object.assign(new Error('permission denied'), { code: 'EACCES' }))
    })
    return fake as unknown as fs.ReadStream
  }) as ReadStreamFactory
  try {
    const response = await rawFetch(`${host.baseUrl}/locked.js`)
    assert.equal(response.status, 500)

    const page = await rawFetch(`${host.baseUrl}/`)
    assert.equal(page.status, 200)
  } finally {
    patchableFs.createReadStream = original
    await host.close()
  }
})

test('a stream error after headers aborts the response instead of crashing', async () => {
  const home = tempDir('denia-static-csp-midstream-')
  const host = await startSecureHost(home, {
    'index.html': INDEX,
    'broken.js': 'console.log("broken")',
  })
  const original = fs.createReadStream
  let injected = false
  patchableFs.createReadStream = ((file, options) => {
    if (injected || !String(file).endsWith('broken.js')) return original(file, options as never)
    injected = true
    const fake = new PassThrough()
    process.nextTick(() => {
      fake.emit('open', 1)
      fake.write('console.log(')
      setTimeout(() => fake.destroy(new Error('simulated read failure')), 10)
    })
    return fake as unknown as fs.ReadStream
  }) as ReadStreamFactory
  try {
    let transferError: unknown
    try {
      const response = await rawFetch(`${host.baseUrl}/broken.js`)
      assert.equal(response.status, 200)
      try {
        await response.text()
      } catch (error) {
        transferError = error
      }
    } catch (error) {
      transferError = error
    }
    // A truncated 200 must surface as a client-visible failure, not a silent
    // success and not a dead host.
    assert.ok(transferError, 'the aborted transfer must reach the client as an error')

    const page = await rawFetch(`${host.baseUrl}/`)
    assert.equal(page.status, 200)
  } finally {
    patchableFs.createReadStream = original
    await host.close()
  }
})

test('a vanished precompressed sidecar falls back to the original entity', async () => {
  const home = tempDir('denia-static-csp-sidecar-')
  const host = await startSecureHost(home, {
    'index.html': INDEX,
    'app.js': 'console.log("original")',
    'app.js.br': 'stale sidecar bytes',
  })
  const original = fs.createReadStream
  patchableFs.createReadStream = ((file, options) => {
    if (String(file).endsWith('app.js.br')) fs.rmSync(file, { force: true })
    return original(file, options as never)
  }) as ReadStreamFactory
  try {
    const response = await rawFetch(`${host.baseUrl}/app.js`, {
      headers: { 'accept-encoding': 'br' },
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-encoding'), null)
    assert.equal(await response.text(), 'console.log("original")')
  } finally {
    patchableFs.createReadStream = original
    await host.close()
  }
})

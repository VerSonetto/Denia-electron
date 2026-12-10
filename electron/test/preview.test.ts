// HTML preview assets: the file reader iframe must load the document and its
// sibling resources from the same path-shaped route, while the host keeps
// preview files inside the selected project and keeps scripts dead.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { startHost } from '../src/host/server.ts'
import type { Host } from '../src/host/server.ts'
import { rawFetch } from './helpers/host-auth.ts'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function previewUrl(host: Host, root: string, file: string): string {
  // New clients embed the capability in the first path segment so relative
  // subresource requests keep it even from a sandboxed (opaque-origin) iframe.
  const token = Buffer.from(`${host.previewKey}\n${root}`, 'utf8').toString('base64url')
  const segments = file.split('/').filter(Boolean).map(encodeURIComponent).join('/')
  return `${host.baseUrl}/api/fs/preview/${token}/${segments}`
}

/** Pre-key URL shape: only the project path, authenticated per request. */
function legacyPreviewUrl(host: Host, root: string, file: string): string {
  const token = Buffer.from(root, 'utf8').toString('base64url')
  const segments = file.split('/').filter(Boolean).map(encodeURIComponent).join('/')
  return `${host.baseUrl}/api/fs/preview/${token}/${segments}`
}

test('preview route serves HTML and referenced browser assets', async () => {
  const home = tempDir('denia-preview-home-')
  const webDir = tempDir('denia-preview-web-')
  const project = tempDir('denia-preview-project-')
  const outside = tempDir('denia-preview-outside-')
  fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html>', 'utf8')
  fs.writeFileSync(
    path.join(project, 'index.html'),
    '<!doctype html><link rel="stylesheet" href="./css/style.css"><img src="./img/pixel.png">',
    'utf8',
  )
  fs.mkdirSync(path.join(project, 'css'))
  fs.mkdirSync(path.join(project, 'img'))
  fs.writeFileSync(path.join(project, 'css', 'style.css'), 'body { background: #123456 }', 'utf8')
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
  fs.writeFileSync(path.join(project, 'img', 'pixel.png'), png)
  fs.writeFileSync(path.join(project, 'main.js'), 'alert(1)', 'utf8')
  fs.writeFileSync(path.join(project, '配置 图.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>', 'utf8')
  fs.writeFileSync(path.join(outside, 'secret.html'), '<p>outside</p>', 'utf8')
  let symlinkCreated = false
  try {
    fs.symlinkSync(path.join(outside, 'secret.html'), path.join(project, 'link.html'))
    symlinkCreated = true
  } catch {
    // Windows without symlink privileges: the lexical path checks still run.
  }

  const host = await startHost({ home, webDir, port: 0 })
  try {
    const html = await fetch(previewUrl(host, project, 'index.html'))
    assert.equal(html.status, 200)
    assert.match(html.headers.get('content-type') ?? '', /^text\/html/)
    assert.equal(html.headers.get('cache-control'), 'no-store')
    assert.equal(html.headers.get('x-content-type-options'), 'nosniff')
    const csp = html.headers.get('content-security-policy') ?? ''
    assert.match(csp, /script-src 'none'/, csp)
    assert.match(csp, /connect-src 'none'/, csp)
    assert.match(csp, /form-action 'none'/, csp)
    assert.match(await html.text(), /style\.css/)

    // Sibling paths are real URL paths, so the browser can resolve ./css and
    // ../img itself. Each one hits the same route with the right MIME.
    const css = await fetch(previewUrl(host, project, 'css/style.css'))
    assert.equal(css.status, 200)
    assert.match(css.headers.get('content-type') ?? '', /^text\/css/)
    assert.match(css.headers.get('content-security-policy') ?? '', /script-src 'none'/)

    const image = await fetch(previewUrl(host, project, 'img/pixel.png'))
    assert.equal(image.status, 200)
    assert.equal(image.headers.get('content-type'), 'image/png')
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png)

    const unicode = await fetch(previewUrl(host, project, '配置 图.svg'))
    assert.equal(unicode.status, 200)
    assert.equal(unicode.headers.get('content-type'), 'image/svg+xml')

    // Scripts are intentionally not previewable: the CSP is the second line
    // of defense if an iframe ever loses its sandbox attribute.
    const script = await fetch(previewUrl(host, project, 'main.js'))
    assert.equal(script.status, 404)

    // HEAD keeps the real length without a body.
    const head = await fetch(previewUrl(host, project, 'img/pixel.png'), { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), String(png.length))
    assert.equal(await head.text(), '')

    // Media players ask for byte ranges; the route must not buffer or break
    // at the first range request.
    const range = await fetch(previewUrl(host, project, 'img/pixel.png'), {
      headers: { range: 'bytes=0-3' },
    })
    assert.equal(range.status, 206)
    assert.equal(range.headers.get('content-range'), `bytes 0-3/${png.length}`)
    assert.deepEqual(Buffer.from(await range.arrayBuffer()), png.subarray(0, 4))

    const unsatisfiable = await fetch(previewUrl(host, project, 'img/pixel.png'), {
      headers: { range: 'bytes=9999-' },
    })
    assert.equal(unsatisfiable.status, 416)
    assert.equal(unsatisfiable.headers.get('content-range'), `bytes */${png.length}`)

    // Encoded traversal must not become a lexical child of the project.
    const escapedToken = Buffer.from(`${host.previewKey}\n${project}`, 'utf8').toString('base64url')
    const escaped = await fetch(
      `${host.baseUrl}/api/fs/preview/${escapedToken}/%2e%2e%2fsecret.html`,
    )
    assert.equal(escaped.status, 400)

    // A symlink inside the project is not followed even when its target is a
    // valid preview file outside the root.
    if (symlinkCreated) {
      const link = await fetch(previewUrl(host, project, 'link.html'))
      assert.equal(link.status, 400)
    }

    // Old URL shapes (path only) still work for an authenticated caller...
    const legacy = await fetch(legacyPreviewUrl(host, project, 'index.html'))
    assert.equal(legacy.status, 200)
    // ...but an anonymous request gets nothing, and a wrong capability is
    // rejected outright.
    const legacyAnonymous = await rawFetch(legacyPreviewUrl(host, project, 'index.html'))
    assert.equal(legacyAnonymous.status, 401)
    const wrongKey = Buffer.from(`not-the-key\n${project}`, 'utf8').toString('base64url')
    const wrong = await fetch(`${host.baseUrl}/api/fs/preview/${wrongKey}/index.html`)
    assert.equal(wrong.status, 403)
  } finally {
    await host.close()
  }
})

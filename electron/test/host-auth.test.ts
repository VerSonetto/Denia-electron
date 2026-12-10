// Problem 1 regressions: the loopback API and terminal WebSocket are no longer
// usable from an arbitrary web page. Every request needs the per-process
// bootstrap token, browser requests must come from Denia's own origin, JSON
// bodies must actually be JSON, and the SPA receives the token only on a local
// same-origin page.

import assert from 'node:assert/strict'
import test from 'node:test'

import { rawFetch } from './helpers/host-auth.ts'
import { startSecureHost, tempDir, tokenHeaders } from './helpers/security-host.ts'

test('local API requires the bootstrap token, even from loopback', async () => {
  const home = tempDir('denia-security-token-')
  const host = await startSecureHost(home)
  try {
    const denied = await rawFetch(`${host.baseUrl}/api/sessions`)
    assert.equal(denied.status, 401)
    const deniedBody = (await denied.json()) as { error: { code: string } }
    assert.equal(deniedBody.error.code, 'local/unauthorized')

    const bootstrap = await rawFetch(`${host.baseUrl}/api/bootstrap`)
    assert.equal(bootstrap.status, 200)
    assert.match(bootstrap.headers.get('set-cookie') ?? '', /denia_local_token=/)
    const info = (await bootstrap.json()) as { token: string; previewKey: string }
    assert.equal(info.token, host.localToken)
    assert.equal(info.previewKey, host.previewKey)
    assert.ok(info.token.length >= 40)

    // Header, cookie and (for WebSocket/EventSource) query all authenticate.
    const viaHeader = await rawFetch(`${host.baseUrl}/api/sessions`, {
      headers: { 'x-denia-local-token': host.localToken },
    })
    assert.equal(viaHeader.status, 200)
    const viaCookie = await rawFetch(`${host.baseUrl}/api/sessions`, {
      headers: { cookie: `denia_local_token=${encodeURIComponent(host.localToken)}` },
    })
    assert.equal(viaCookie.status, 200)
    const viaQuery = await rawFetch(
      `${host.baseUrl}/api/sessions?token=${encodeURIComponent(host.localToken)}`,
    )
    assert.equal(viaQuery.status, 200)

    // The SPA receives the token only on a local same-origin page.
    const page = await rawFetch(`${host.baseUrl}/`)
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.ok(html.includes('__DENIA_LOCAL_TOKEN__'))
    assert.ok(html.includes(host.localToken))

    // A cross-site page load gets the shell but no token.
    const crossSite = await rawFetch(`${host.baseUrl}/`, {
      headers: { origin: 'https://example.com' },
    })
    assert.equal(crossSite.status, 200)
    assert.equal((await crossSite.text()).includes(host.localToken), false)
  } finally {
    await host.close()
  }
})

test('cross-site origins are rejected before authentication', async () => {
  const home = tempDir('denia-security-origin-')
  const host = await startSecureHost(home)
  try {
    const createBody = JSON.stringify({ cwd: home })
    const evil = await rawFetch(`${host.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: tokenHeaders(host, {
        'content-type': 'application/json',
        origin: 'https://example.com',
      }),
      body: createBody,
    })
    assert.equal(evil.status, 403)
    assert.equal(((await evil.json()) as { error: { code: string } }).error.code, 'http/origin')

    const fetchMetadata = await rawFetch(`${host.baseUrl}/api/sessions`, {
      headers: tokenHeaders(host, { 'sec-fetch-site': 'cross-site' }),
    })
    assert.equal(fetchMetadata.status, 403)

    const sameOrigin = await rawFetch(`${host.baseUrl}/api/sessions`, {
      headers: tokenHeaders(host, { origin: host.baseUrl, 'sec-fetch-site': 'same-origin' }),
    })
    assert.equal(sameOrigin.status, 200)

    // The configured public address is a legitimate origin for remote devices.
    host.remote.writeConfig({ publicUrl: 'https://denia.example.com' })
    const publicOrigin = await rawFetch(`${host.baseUrl}/api/sessions`, {
      headers: tokenHeaders(host, { origin: 'https://denia.example.com' }),
    })
    assert.equal(publicOrigin.status, 200)
    // A different public origin still fails.
    const otherOrigin = await rawFetch(`${host.baseUrl}/api/sessions`, {
      headers: tokenHeaders(host, { origin: 'https://other.example.com' }),
    })
    assert.equal(otherOrigin.status, 403)
  } finally {
    await host.close()
  }
})

test('readJson only accepts application/json bodies', async () => {
  const home = tempDir('denia-security-content-type-')
  const host = await startSecureHost(home)
  try {
    const simple = await rawFetch(`${host.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: tokenHeaders(host, { 'content-type': 'text/plain' }),
      body: JSON.stringify({ cwd: home }),
    })
    assert.equal(simple.status, 415)
    assert.equal(
      ((await simple.json()) as { error: { code: string } }).error.code,
      'http/unsupported-media-type',
    )

    const form = await rawFetch(`${host.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: tokenHeaders(host, { 'content-type': 'application/x-www-form-urlencoded' }),
      body: 'cwd=x',
    })
    assert.equal(form.status, 415)

    const good = await rawFetch(`${host.baseUrl}/api/sessions`, {
      method: 'POST',
      headers: tokenHeaders(host, { 'content-type': 'application/json' }),
      body: JSON.stringify({ cwd: home }),
    })
    assert.equal(good.status, 201)
  } finally {
    await host.close()
  }
})

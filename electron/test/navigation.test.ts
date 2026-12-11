// Navigation policy regressions for the main window.
//
// The console is served from a local origin, but it renders untrusted
// Markdown (and remote sessions can feed it arbitrary links). Two boundaries
// must hold:
//   - renderer-initiated main-frame navigation may only stay on the console's
//     own origin; external pages, file: and javascript: are blocked;
//   - anything forwarded to the OS via shell.openExternal is limited to
//     http:, https: and mailto: — the mailto: case keeps Markdown email links
//     working now that they are opened through target="_blank".

import assert from 'node:assert/strict'
import test from 'node:test'

import { isExternalNavigationAllowed, isSameOriginNavigation } from '../src/navigation.ts'

test('external allowlist admits http, https and mailto only', () => {
  for (const url of [
    'https://example.com/docs?q=1#top',
    'http://127.0.0.1:43655/api/sessions',
    'mailto:user@example.com',
    'mailto:user@example.com?subject=Hello%20Denia',
    'MAILTO:user@example.com',
  ]) {
    assert.equal(isExternalNavigationAllowed(url), true, `expected allowed: ${url}`)
  }

  for (const url of [
    'file:///C:/Windows/System32/calc.exe',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'about:blank',
    'chrome://settings',
    'smb://server/share',
    'ms-msdt:/id',
    'denia-custom:payload',
    '//example.com/protocol-relative',
    'relative/path',
    '',
    'not a url',
  ]) {
    assert.equal(isExternalNavigationAllowed(url), false, `expected rejected: ${url}`)
  }
})

test('main-frame navigation may only stay on the console origin', () => {
  const origin = 'http://127.0.0.1:43655'

  for (const url of [
    'http://127.0.0.1:43655',
    'http://127.0.0.1:43655/',
    'http://127.0.0.1:43655/#s=abc',
    'http://127.0.0.1:43655/api/sessions?limit=20',
    'HTTP://127.0.0.1:43655/uppercase-scheme',
    'http://user:pw@127.0.0.1:43655/with-credentials',
  ]) {
    assert.equal(isSameOriginNavigation(url, origin), true, `expected allowed: ${url}`)
  }

  for (const url of [
    'https://127.0.0.1:43655/',
    'http://127.0.0.1:43656/',
    'http://localhost:43655/',
    'http://example.com/',
    'http://127.0.0.1:43655.evil.com/',
    'http://127.0.0.1:pw@evil.com/',
    'http://evil.com/?next=http://127.0.0.1:43655',
    'file:///C:/Windows/System32/calc.exe',
    'javascript:alert(1)',
    'mailto:user@example.com',
    'about:blank',
    '//127.0.0.1:43655/protocol-relative',
    'relative/path',
    '',
  ]) {
    assert.equal(isSameOriginNavigation(url, origin), false, `expected blocked: ${url}`)
  }

  // The splash phase has no trusted origin yet: every navigation is refused.
  assert.equal(isSameOriginNavigation('http://127.0.0.1:43655/', ''), false)
  assert.equal(isSameOriginNavigation('file:///splash.html', 'null'), false)
})

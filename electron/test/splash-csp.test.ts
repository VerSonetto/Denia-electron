// The file:// splash page cannot receive a CSP response header, so it carries
// a meta policy instead. That policy is only as good as its hashes: this test
// keeps the inline script hash in step with the document (line endings are
// normalized exactly like the HTML parser does) so an edit cannot silently
// leave the startup page without its script or, worse, without the policy.

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const SPLASH = path.resolve(import.meta.dirname, '..', 'src', 'splash.html')

test('splash.html CSP meta matches its inline resources and forbids eval', () => {
  const html = fs.readFileSync(SPLASH, 'utf8')
  const meta = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/i)
  assert.ok(meta, 'splash.html must declare a Content-Security-Policy meta')
  const csp = meta[1]
  assert.ok(csp, 'CSP meta must not be empty')

  assert.match(csp, /default-src 'none'/)
  assert.doesNotMatch(csp, /'unsafe-eval'/)
  // The page has one inline <style> block and no external stylesheet/script.
  assert.match(csp, /style-src 'unsafe-inline'/)
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/, 'scripts are hash-allowed, not inline-allowed')

  const scripts: string[] = []
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (/\bsrc\s*=/i.test(match[1] ?? '')) continue
    const body = (match[2] ?? '').replace(/\r\n?/g, '\n')
    if (body !== '') scripts.push(body)
  }
  assert.ok(scripts.length > 0, 'splash.html must keep its inline script')
  for (const body of scripts) {
    const digest = crypto.createHash('sha256').update(body, 'utf8').digest('base64')
    assert.ok(csp.includes(`'sha256-${digest}'`), 'every inline script body needs a CSP hash')
  }

  // A meta policy only governs the markup that follows it.
  const policyAt = html.indexOf('<meta http-equiv="Content-Security-Policy"')
  assert.ok(policyAt >= 0 && policyAt < html.indexOf('<style'))
  assert.ok(policyAt < html.indexOf('<script'))
})

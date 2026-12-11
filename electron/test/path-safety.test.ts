// Problem 3 regressions: Windows path traversal.
//   - decoded `..\..\victim` session ids are rejected before any join;
//   - project file/tree routes reject sibling-prefix and backslash escapes;
//   - the shared safeJoin helper rejects drives, UNC and parent segments.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { inside, safeJoin, safeResolve } from '../src/core/paths.ts'
import { rawFetch } from './helpers/host-auth.ts'
import { startSecureHost, tempDir, tokenHeaders } from './helpers/security-host.ts'

test('session delete rejects Windows-style traversal ids without touching the victim', async () => {
  const home = tempDir('denia-security-session-')
  const victim = path.join(path.dirname(home), `denia-victim-${process.pid}-${Date.now()}`)
  fs.mkdirSync(victim, { recursive: true })
  fs.writeFileSync(path.join(victim, 'keep.txt'), 'do not delete', 'utf8')
  const host = await startSecureHost(home)
  try {
    const target = encodeURIComponent(path.basename(victim))
    for (const id of [`..%5C..%5C${target}`, `%2e%2e%2f%2e%2e%2f${target}`]) {
      const response = await rawFetch(`${host.baseUrl}/api/sessions/${id}`, {
        method: 'DELETE',
        headers: tokenHeaders(host),
      })
      assert.ok(
        response.status === 400 || response.status === 404,
        `expected 400/404 for ${id}, got ${response.status}`,
      )
    }
    // The route must not validate an invalid id as "not found" after joining it.
    assert.equal(fs.existsSync(path.join(victim, 'keep.txt')), true)
    assert.equal(fs.readFileSync(path.join(victim, 'keep.txt'), 'utf8'), 'do not delete')
  } finally {
    await host.close()
    fs.rmSync(victim, { recursive: true, force: true })
  }
})

test('project file/tree routes reject sibling-prefix and backslash traversal', async () => {
  const home = tempDir('denia-security-fs-home-')
  const project = tempDir('denia-security-project-')
  // Share the directory-name prefix with `project` to reproduce the old
  // startsWith() bug (`D:\project-evil` accepted for `D:\project`).
  const sibling = `${project}-evil`
  fs.mkdirSync(sibling, { recursive: true })
  fs.writeFileSync(path.join(sibling, 'secret.txt'), 'sibling-secret-bytes', 'utf8')
  fs.writeFileSync(path.join(project, 'ok.txt'), 'inside', 'utf8')
  const host = await startSecureHost(home)
  try {
    const attempts = [
      `/api/fs/file?path=${encodeURIComponent(project)}&file=${encodeURIComponent(`../${path.basename(sibling)}/secret.txt`)}`,
      `/api/fs/file?path=${encodeURIComponent(project)}&file=${encodeURIComponent(`..\\${path.basename(sibling)}\\secret.txt`)}`,
      `/api/fs/tree?path=${encodeURIComponent(project)}&dir=${encodeURIComponent(`../${path.basename(sibling)}`)}`,
    ]
    for (const route of attempts) {
      const response = await rawFetch(`${host.baseUrl}${route}`, { headers: tokenHeaders(host) })
      assert.equal(response.status, 400, route)
      const text = await response.text()
      assert.equal(text.includes('sibling-secret-bytes'), false, route)
    }

    const ok = await rawFetch(
      `${host.baseUrl}/api/fs/file?path=${encodeURIComponent(project)}&file=ok.txt`,
      { headers: tokenHeaders(host) },
    )
    assert.equal(ok.status, 200)
    assert.match(await ok.text(), /inside/)
  } finally {
    await host.close()
    fs.rmSync(project, { recursive: true, force: true })
    fs.rmSync(sibling, { recursive: true, force: true })
  }
})

test('safeJoin rejects drives, UNC, backslashes and parent segments', () => {
  const root = tempDir('denia-security-paths-')
  try {
    assert.throws(() => safeJoin(root, '..'))
    assert.throws(() => safeJoin(root, '../victim'))
    assert.throws(() => safeJoin(root, '..\\victim'))
    assert.throws(() => safeJoin(root, 'sub\\file'))
    assert.throws(() => safeJoin(root, 'C:\\victim'))
    assert.throws(() => safeJoin(root, 'C:victim'))
    assert.throws(() => safeJoin(root, '\\\\server\\share'))
    assert.throws(() => safeJoin(root, '/etc/passwd'))
    assert.equal(safeResolve(root, 'sub/file'), path.join(root, 'sub', 'file'))
    assert.equal(inside(root, root), true)
    assert.equal(inside(root, path.join(root, 'sub', 'file')), true)
    assert.equal(inside(root, `${root}-evil`), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

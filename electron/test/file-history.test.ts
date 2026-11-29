// File rewind storage: v2 compression, migration, GC and restore safety.
//
// These tests exercise the on-disk contract directly; the HTTP rewind flow is
// covered by rewind.test.ts.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { FileHistoryStore } from '../src/session/file-history.ts'
import { rootSessionIdOf } from '../src/host/services.ts'
import type { SessionHeader } from '../src/core/wire.ts'

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

function storedFiles(home: string): string[] {
  return walk(path.join(home, 'file-history')).filter(
    (file) => path.basename(file) !== 'snapshots.json',
  )
}

function storedBytes(home: string): number {
  return storedFiles(home).reduce((total, file) => total + fs.statSync(file).size, 0)
}

function writeSessionHeader(home: string, sessionId: string, cwd: string): void {
  const dir = path.join(home, 'sessions', sessionId)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'session.jsonl'),
    JSON.stringify({ type: 'session', version: 0, id: sessionId, cwd }) + '\n',
    'utf8',
  )
}

function ageTree(dir: string, ageMs = 2 * 24 * 60 * 60 * 1000): void {
  const stamp = new Date(Date.now() - ageMs)
  for (const file of walk(dir)) fs.utimesSync(file, stamp, stamp)
  fs.utimesSync(dir, stamp, stamp)
}

test('v2 stores repeated versions as a compressed delta chain and restores them', () => {
  const home = tempDir('denia-fh-v2-')
  const cwd = tempDir('denia-fh-cwd-')
  const file = path.join(cwd, 'big.txt')
  const original = 'v0\n' + 'line-with-some-payload\n'.repeat(5_000)
  fs.writeFileSync(file, original, 'utf8')

  const history = new FileHistoryStore(home)
  history.snapshot('s', cwd, 1)
  const backend = history.backend('s', cwd)
  backend.trackBeforeWrite(file)
  for (let index = 1; index <= 20; index += 1) {
    fs.writeFileSync(file, `v${index}\n` + 'line-with-some-payload\n'.repeat(5_000), 'utf8')
    history.snapshot('s', cwd, 1 + index)
  }

  const index = JSON.parse(
    fs.readFileSync(path.join(home, 'file-history', 's', 'snapshots.json'), 'utf8'),
  ) as { format: number }
  assert.equal(index.format, 2)

  const rawBytes = original.length * 21
  assert.ok(
    storedBytes(home) < rawBytes / 4,
    `compressed history should be much smaller than ${rawBytes} bytes`,
  )
  assert.ok(storedFiles(home).some((entry) => entry.includes(`${path.sep}deltas${path.sep}`)))

  const middle = history.diff('s', cwd, 11)
  assert.deepEqual(middle, [{ path: 'big.txt', action: 'restore' }])
  assert.deepEqual(history.rewind('s', cwd, 11), ['big.txt'])
  assert.match(fs.readFileSync(file, 'utf8'), /^v10\n/)

  assert.deepEqual(history.rewind('s', cwd, 1), ['big.txt'])
  assert.equal(fs.readFileSync(file, 'utf8'), original)
  assert.deepEqual(history.diff('s', cwd, 1), [])
})

test('only the first write per turn is pinned to the checkpoint', () => {
  const home = tempDir('denia-fh-skip-')
  const cwd = tempDir('denia-fh-cwd-')
  const file = path.join(cwd, 'a.txt')
  fs.writeFileSync(file, 'v0', 'utf8')

  const history = new FileHistoryStore(home)
  history.snapshot('s', cwd, 1)
  const backend = history.backend('s', cwd)
  for (let index = 1; index <= 5; index += 1) {
    backend.trackBeforeWrite(file)
    fs.writeFileSync(file, `v${index}`, 'utf8')
  }
  history.snapshot('s', cwd, 2)

  // v0 (pinned to checkpoint 1) and v5 (checkpoint 2); v1-v4 are dead.
  assert.equal(storedFiles(home).length, 2)
  assert.deepEqual(history.rewind('s', cwd, 1), ['a.txt'])
  assert.equal(fs.readFileSync(file, 'utf8'), 'v0')
})

test('v1 indexes migrate to v2 and old full copies disappear', () => {
  const home = tempDir('denia-fh-migrate-')
  const cwd = tempDir('denia-fh-cwd-')
  const file = path.join(cwd, 'a.txt')
  fs.writeFileSync(file, 'v2', 'utf8')

  const dir = path.join(home, 'file-history', 's')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, '1-backup'), 'v1', 'utf8')
  fs.writeFileSync(
    path.join(dir, 'snapshots.json'),
    JSON.stringify([
      { message_seq: 1, time: 1, files: { 'a.txt': { backup: '1-backup', version: 1 } } },
    ]),
    'utf8',
  )

  const history = new FileHistoryStore(home)
  assert.deepEqual(history.diff('s', cwd, 1), [{ path: 'a.txt', action: 'restore' }])
  assert.deepEqual(history.rewind('s', cwd, 1), ['a.txt'])
  assert.equal(fs.readFileSync(file, 'utf8'), 'v1')

  const index = JSON.parse(fs.readFileSync(path.join(dir, 'snapshots.json'), 'utf8')) as {
    format: number
  }
  assert.equal(index.format, 2)
  assert.equal(fs.existsSync(path.join(dir, '1-backup')), false)
  assert.equal(fs.existsSync(path.join(dir, 'snapshots.v1.json')), false)
})

test('rewind refuses to touch files when a target blob is missing', () => {
  const home = tempDir('denia-fh-atomic-')
  const cwd = tempDir('denia-fh-cwd-')
  const first = path.join(cwd, 'a.txt')
  const second = path.join(cwd, 'b.txt')
  fs.writeFileSync(first, 'a0', 'utf8')
  fs.writeFileSync(second, 'b0', 'utf8')

  const history = new FileHistoryStore(home)
  history.snapshot('s', cwd, 1)
  const backend = history.backend('s', cwd)
  backend.trackBeforeWrite(first)
  backend.trackBeforeWrite(second)
  fs.writeFileSync(first, 'a1', 'utf8')
  fs.writeFileSync(second, 'b1', 'utf8')
  history.snapshot('s', cwd, 2)

  const dir = path.join(home, 'file-history', 's')
  const index = JSON.parse(fs.readFileSync(path.join(dir, 'snapshots.json'), 'utf8')) as {
    snapshots: { message_seq: number; files: Record<string, { backup: string | null }> }[]
  }
  const target = index.snapshots.find((snapshot) => snapshot.message_seq === 1)!
  const ref = target.files[path.resolve(first)]!.backup!
  for (const file of storedFiles(home)) {
    if (path.basename(file).startsWith(ref)) fs.rmSync(file, { force: true })
  }

  assert.throws(() => history.rewind('s', cwd, 1), /文件备份缺失/)
  assert.equal(fs.readFileSync(first, 'utf8'), 'a1')
  assert.equal(fs.readFileSync(second, 'utf8'), 'b1')
})

test('maintenance packs an idle v1 session without a client access', async () => {
  const home = tempDir('denia-fh-maintain-')
  const cwd = tempDir('denia-fh-cwd-')
  writeSessionHeader(home, 's', cwd)
  const file = path.join(cwd, 'a.txt')
  fs.writeFileSync(file, 'v2', 'utf8')

  const dir = path.join(home, 'file-history', 's')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, '1-backup'), 'v1', 'utf8')
  fs.writeFileSync(
    path.join(dir, 'snapshots.json'),
    JSON.stringify([
      { message_seq: 1, time: 1, files: { 'a.txt': { backup: '1-backup', version: 1 } } },
    ]),
    'utf8',
  )
  ageTree(dir)

  const history = new FileHistoryStore(home)
  await history.maintain()

  const index = JSON.parse(fs.readFileSync(path.join(dir, 'snapshots.json'), 'utf8')) as {
    format: number
  }
  assert.equal(index.format, 2)
  assert.equal(fs.existsSync(path.join(dir, '1-backup')), false)
  assert.deepEqual(history.rewind('s', cwd, 1), ['a.txt'])
  assert.equal(fs.readFileSync(file, 'utf8'), 'v1')
})

test('sweep removes dead versions, orphan histories and deleted sessions', () => {
  const home = tempDir('denia-fh-gc-')
  const cwd = tempDir('denia-fh-cwd-')
  const file = path.join(cwd, 'a.txt')
  fs.writeFileSync(file, 'v0', 'utf8')
  writeSessionHeader(home, 's', cwd)

  const history = new FileHistoryStore(home)
  history.snapshot('s', cwd, 1)
  const backend = history.backend('s', cwd)
  backend.trackBeforeWrite(file)
  fs.writeFileSync(file, 'v1', 'utf8')
  history.snapshot('s', cwd, 2)
  fs.writeFileSync(file, 'v2', 'utf8')
  history.snapshot('s', cwd, 3)
  // Keep only checkpoint 1: v1/v2 blobs are now dead weight.
  assert.deepEqual(history.rewind('s', cwd, 1), ['a.txt'])

  // A subagent history has no user checkpoint and can never be rewound.
  const orphan = path.join(home, 'file-history', 'subagent')
  fs.mkdirSync(orphan, { recursive: true })
  fs.writeFileSync(path.join(orphan, '1-x'), 'x'.repeat(1_000), 'utf8')
  const subagentSession = path.join(home, 'sessions', 'subagent')
  fs.mkdirSync(subagentSession, { recursive: true })
  fs.writeFileSync(path.join(subagentSession, 'subagent.json'), '{}', 'utf8')

  // A session log that no longer exists leaves an unreachable v1 history.
  const deleted = path.join(home, 'file-history', 'deleted')
  fs.mkdirSync(deleted, { recursive: true })
  fs.writeFileSync(path.join(deleted, '1-y'), 'y', 'utf8')
  fs.writeFileSync(
    path.join(deleted, 'snapshots.json'),
    JSON.stringify([{ message_seq: 1, time: 1, files: {} }]),
    'utf8',
  )

  ageTree(path.join(home, 'file-history', 'subagent'))
  ageTree(deleted)
  for (const entry of storedFiles(home)) {
    const stamp = new Date(Date.now() - 2 * 60 * 60 * 1000)
    fs.utimesSync(entry, stamp, stamp)
  }

  const before = storedFiles(home).length
  const swept = history.sweep()
  assert.ok(swept.removedDirs >= 2)
  assert.ok(swept.removedFiles >= 1)
  assert.equal(fs.existsSync(orphan), false)
  assert.equal(fs.existsSync(deleted), false)
  assert.ok(storedFiles(home).length < before)
  // The referenced version still restores after the sweep.
  fs.writeFileSync(file, 'changed-again', 'utf8')
  assert.deepEqual(history.rewind('s', cwd, 1), ['a.txt'])
  assert.equal(fs.readFileSync(file, 'utf8'), 'v0')
})

test('deleting a session removes its on-disk history', () => {
  const home = tempDir('denia-fh-delete-')
  const cwd = tempDir('denia-fh-cwd-')
  const file = path.join(cwd, 'a.txt')
  fs.writeFileSync(file, 'v0', 'utf8')

  const history = new FileHistoryStore(home)
  history.snapshot('s', cwd, 1)
  history.backend('s', cwd).trackBeforeWrite(file)
  assert.ok(fs.existsSync(path.join(home, 'file-history', 's')))

  history.deleteSession('s')
  assert.equal(fs.existsSync(path.join(home, 'file-history', 's')), false)
})

test('rootSessionIdOf follows parent links and survives a cycle', () => {
  const parents: Record<string, string | undefined> = {
    leaf: 'middle',
    middle: 'root',
    root: undefined,
    a: 'b',
    b: 'a',
  }
  const headerOf = (sessionId: string): SessionHeader | null => {
    if (!(sessionId in parents)) return null
    return { parent_session: parents[sessionId] } as SessionHeader
  }
  assert.equal(rootSessionIdOf(headerOf, 'leaf'), 'root')
  assert.equal(rootSessionIdOf(headerOf, 'missing'), 'missing')
  assert.ok(['a', 'b'].includes(rootSessionIdOf(headerOf, 'a')))
})

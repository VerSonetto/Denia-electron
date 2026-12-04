// Per-turn net changes: the recorder must compare the first pre-write bytes
// with the final bytes, not add up tool operations.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SessionStore } from '../src/session/store.ts'
import {
  TurnChangeRecorder,
  readTurnChanges,
  removeTurnChangesAfter,
} from '../src/session/turn-changes.ts'

function harness() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-turn-changes-home-'))
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-turn-changes-cwd-'))
  const store = new SessionStore(home)
  const session = store.create(cwd)
  return { store, session, cwd }
}

test('write_file overwrite is a net modified file, not a created file', () => {
  const { store, session, cwd } = harness()
  const file = path.join(cwd, 'src', 'a.ts')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'old\nkeep\n', 'utf8')

  const recorder = new TurnChangeRecorder(store, session.id, 1, [cwd])
  recorder.beforeWrite(file)
  fs.writeFileSync(file, 'new\nkeep\nextra\n', 'utf8')
  const record = recorder.finish()

  assert.equal(record.status, 'recorded')
  assert.equal(record.files.length, 1)
  const changed = record.files[0]!
  assert.equal(changed.path, 'src/a.ts')
  assert.equal(changed.kind, 'modified')
  assert.equal(changed.added, 2)
  assert.equal(changed.removed, 1)
  assert.equal(record.added, 2)
  assert.equal(record.removed, 1)
  assert.deepEqual(readTurnChanges(store, session.id, 1), record)
})

test('an edit reverted within the turn has no final net change', () => {
  const { store, session, cwd } = harness()
  const file = path.join(cwd, 'a.ts')
  fs.writeFileSync(file, 'A\n', 'utf8')

  const recorder = new TurnChangeRecorder(store, session.id, 2, [cwd])
  recorder.beforeWrite(file)
  fs.writeFileSync(file, 'B\n', 'utf8')
  fs.writeFileSync(file, 'A\n', 'utf8')
  const record = recorder.finish()

  assert.deepEqual(record.files, [])
  assert.equal(record.added, 0)
  assert.equal(record.removed, 0)
  assert.notEqual(readTurnChanges(store, session.id, 2), null)
})

test('a new file is recorded as added from an empty baseline', () => {
  const { store, session, cwd } = harness()
  const file = path.join(cwd, 'notes', 'new.md')

  const recorder = new TurnChangeRecorder(store, session.id, 3, [cwd])
  recorder.beforeWrite(file)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'hello\nworld\n', 'utf8')
  const record = recorder.finish()

  assert.equal(record.files[0]!.kind, 'added')
  assert.equal(record.files[0]!.path, 'notes/new.md')
  assert.equal(record.added, 2)
})

test('a file created and deleted within the turn nets to nothing', () => {
  const { store, session, cwd } = harness()
  const file = path.join(cwd, 'temporary.ts')

  const recorder = new TurnChangeRecorder(store, session.id, 4, [cwd])
  recorder.beforeWrite(file)
  fs.writeFileSync(file, 'temporary\n', 'utf8')
  fs.rmSync(file)
  const record = recorder.finish()

  assert.deepEqual(record.files, [])
})

test('an unfinished turn is marked partial even when it wrote a file', () => {
  const { store, session, cwd } = harness()
  const file = path.join(cwd, 'a.ts')
  fs.writeFileSync(file, 'old\n', 'utf8')
  const recorder = new TurnChangeRecorder(store, session.id, 3, [cwd])
  recorder.beforeWrite(file)
  fs.writeFileSync(file, 'new\n', 'utf8')
  const record = recorder.finish(false)
  assert.equal(record.status, 'partial')
  assert.equal(record.files[0]!.kind, 'modified')
})

test('rewind cleanup drops records from the abandoned branch', () => {
  const { store, session, cwd } = harness()
  const file = path.join(cwd, 'a.ts')
  fs.writeFileSync(file, 'base\n', 'utf8')
  for (const turn of [1, 2]) {
    const recorder = new TurnChangeRecorder(store, session.id, turn, [cwd])
    recorder.beforeWrite(file)
    fs.writeFileSync(file, `turn ${turn}\n`, 'utf8')
    recorder.finish()
  }
  assert.notEqual(readTurnChanges(store, session.id, 2), null)
  removeTurnChangesAfter(store, session.id, 1)
  assert.notEqual(readTurnChanges(store, session.id, 1), null)
  assert.equal(readTurnChanges(store, session.id, 2), null)
})

test('missing records and binary files are represented without fake line counts', () => {
  const { store, session, cwd } = harness()
  const binary = path.join(cwd, 'image.bin')
  fs.writeFileSync(binary, Buffer.from([0, 1, 2, 3]))

  const recorder = new TurnChangeRecorder(store, session.id, 5, [cwd])
  recorder.beforeWrite(binary)
  fs.writeFileSync(binary, Buffer.from([0, 4, 5, 6]))
  const record = recorder.finish()

  assert.equal(record.status, 'partial')
  assert.equal(record.files[0]!.kind, 'binary')
  assert.equal(record.files[0]!.added, 0)
  assert.equal(record.files[0]!.removed, 0)
  assert.equal(readTurnChanges(store, session.id, 99), null)
})

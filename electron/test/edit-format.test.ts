// The edit tool must not fail because the model writes LF while the file uses
// CRLF (or the reverse), or because a UTF-8 BOM precedes the matched text.
// Untouched bytes and the file's line-ending style must survive the edit.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { EditTool } from '../src/tools/files.ts'
import type { ToolContext } from '../src/tools/types.ts'

function context(cwd: string): ToolContext {
  return {
    sessionId: 'edit-format',
    callId: 'call-1',
    cwd,
    roots: [cwd],
    confined: true,
    cancel: new AbortController().signal,
    emit: () => {},
  }
}

async function edit(content: string, args: Record<string, unknown>): Promise<{
  text: string
  isError: boolean
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-edit-format-'))
  const file = path.join(dir, 'sample.txt')
  fs.writeFileSync(file, content, 'utf8')
  const output = await EditTool.execute({ path: 'sample.txt', ...args }, context(dir))
  return { text: fs.readFileSync(file, 'utf8'), isError: output.isError }
}

test('LF old_string matches a CRLF file and the replacement keeps CRLF', async () => {
  const result = await edit('alpha\r\nbeta\r\ngamma\r\n', {
    old_string: 'alpha\nbeta',
    new_string: 'one\ntwo',
  })
  assert.equal(result.isError, false)
  assert.equal(result.text, 'one\r\ntwo\r\ngamma\r\n')
})

test('CRLF old_string matches an LF file and the replacement keeps LF', async () => {
  const result = await edit('alpha\nbeta\ngamma\n', {
    old_string: 'alpha\r\nbeta',
    new_string: 'one\r\ntwo',
  })
  assert.equal(result.isError, false)
  assert.equal(result.text, 'one\ntwo\ngamma\n')
})

test('a leading UTF-8 BOM is ignored for matching and preserved on disk', async () => {
  const result = await edit('\uFEFFheader\r\nbody\r\n', {
    old_string: 'header\nbody',
    new_string: 'HEADER\nBODY',
  })
  assert.equal(result.isError, false)
  assert.equal(result.text, '\uFEFFHEADER\r\nBODY\r\n')
})

test('untouched mixed line endings stay byte-identical', async () => {
  const result = await edit('first\r\nsecond\nthird', {
    old_string: 'second',
    new_string: 'SECOND',
  })
  assert.equal(result.isError, false)
  assert.equal(result.text, 'first\r\nSECOND\nthird')
})

test('a single-line match takes the file line ending when the replacement adds lines', async () => {
  const result = await edit('x = 1\r\ny = 2\r\n', {
    old_string: 'x = 1',
    new_string: 'x = 1\nz = 3',
  })
  assert.equal(result.isError, false)
  assert.equal(result.text, 'x = 1\r\nz = 3\r\ny = 2\r\n')
})

test('replace_all adapts each match to its own line-ending style', async () => {
  const result = await edit('a\r\nb\r\nNEXT\r\na\nb\r\n', {
    old_string: 'a\nb',
    new_string: 'x\ny',
    replace_all: true,
  })
  assert.equal(result.isError, false)
  assert.equal(result.text, 'x\r\ny\r\nNEXT\r\nx\ny\r\n')
})

test('CR-only line endings are matched and preserved', async () => {
  const result = await edit('a\rb\rc', {
    old_string: 'a\nb',
    new_string: 'x\ny',
  })
  assert.equal(result.isError, false)
  assert.equal(result.text, 'x\ry\rc')
})

test('multiple edits apply atomically with per-region line endings', async () => {
  const result = await edit('a\r\nb\r\nC\r\ntail', {
    edits: [
      { old_string: 'a\nb', new_string: 'A\nB' },
      { old_string: 'C', new_string: 'C\nD' },
    ],
  })
  assert.equal(result.isError, false)
  assert.equal(result.text, 'A\r\nB\r\nC\r\nD\r\ntail')
})

test('a genuine mismatch still fails and leaves the file untouched', async () => {
  const content = 'hello\r\nworld\r\n'
  const result = await edit(content, {
    old_string: 'hello\nworlx',
    new_string: 'nope',
  })
  assert.equal(result.isError, true)
  assert.equal(result.text, content)
})

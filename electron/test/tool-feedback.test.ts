// Tool results must tell the model how to continue or correct itself, while
// keeping the original result intact when it is complete.
//
// These tests exercise the real tool entry points: read_file paging feedback,
// long-line truncation, a completed-but-failing command, and a cancelled
// command that must never look like complete evidence.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { BashTool } from '../src/tools/bash.ts'
import { ReadFileTool } from '../src/tools/files.ts'
import { GlobTool, LsTool } from '../src/tools/search.ts'
import type { ToolContext } from '../src/tools/types.ts'

function context(cwd: string, cancel = new AbortController().signal): ToolContext {
  return {
    sessionId: 'tool-feedback',
    callId: 'call-1',
    cwd,
    roots: [cwd],
    confined: true,
    cancel,
    emit: () => {},
  }
}

function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

test('read_file keeps a complete page byte-for-byte and adds no footer', async () => {
  const root = tempDir('denia-feedback-read-')
  fs.writeFileSync(path.join(root, 'a.txt'), 'alpha\nbeta', 'utf8')
  const output = await ReadFileTool.execute({ path: 'a.txt' }, context(root))
  assert.equal(output.isError, false)
  assert.equal(output.content, 'a.txt 第 1-2 行（2 行）:\nalpha\nbeta')
})

test('read_file points out an offset past the end instead of pretending it read a page', async () => {
  const root = tempDir('denia-feedback-offset-')
  fs.writeFileSync(path.join(root, 'a.txt'), 'one\ntwo\nthree', 'utf8')
  const output = await ReadFileTool.execute({ path: 'a.txt', offset: 10 }, context(root))
  assert.equal(output.isError, false)
  assert.match(output.content, /第 10-10 行（0 行）/)
  assert.match(output.content, /offset=10 超出文件末尾;文件共 3 行/)
  assert.match(output.content, /offset=1\.\.3/)
})

test('read_file warns when a long line was cut and names the next useful step', async () => {
  const root = tempDir('denia-feedback-longline-')
  fs.writeFileSync(path.join(root, 'long.txt'), `${'x'.repeat(5_000)}\nshort`, 'utf8')
  const output = await ReadFileTool.execute({ path: 'long.txt' }, context(root))
  assert.equal(output.isError, false)
  assert.match(output.content, /本行超长,已截断/)
  assert.match(output.content, /不要假定已看到整行/)
  assert.match(output.content, /grep 定位/)
})

test('ls and glob do not report an out-of-range offset as an empty result', async () => {
  const root = tempDir('denia-feedback-search-')
  fs.writeFileSync(path.join(root, 'a.ts'), 'a', 'utf8')
  fs.writeFileSync(path.join(root, 'b.ts'), 'b', 'utf8')
  const ls = await LsTool.execute({ path: '.', offset: 99 }, context(root))
  assert.match(ls.content, /offset=99 超出目录条目数/)
  assert.match(ls.content, /offset=0\.\./)
  assert.doesNotMatch(ls.content, /空目录/)
  const glob = await GlobTool.execute({ pattern: '*.ts', offset: 99 }, context(root))
  assert.match(glob.content, /offset=99 超出匹配数/)
  assert.match(glob.content, /offset=0\.\./)
  assert.doesNotMatch(glob.content, /^没有匹配/)
})

test('a completed command with a non-zero exit code says how to diagnose it', async () => {
  const root = tempDir('denia-feedback-bash-')
  // A script path avoids shell-specific -e quoting on Windows.
  const script = path.join(root, 'exit3.js')
  fs.writeFileSync(script, 'process.exit(3)\n', 'utf8')
  const output = await BashTool.execute(
    { command: `node ${JSON.stringify(script)}` },
    context(root),
  )
  assert.equal(output.isError, false, 'the command itself completed; the exit code is the failure')
  assert.match(output.content, /退出码: 3/)
  assert.match(output.content, /先读 stderr 与末尾输出定位原因/)
  assert.match(output.content, /不要原样重试同一命令/)
  assert.deepEqual(
    (output.meta as { evidence_complete?: boolean }).evidence_complete,
    true,
    'captured output is complete even though the command failed',
  )
})

test('a cancelled command never claims complete evidence', async () => {
  const root = tempDir('denia-feedback-cancel-')
  const controller = new AbortController()
  controller.abort()
  const output = await BashTool.execute(
    { command: 'node -e "console.log(1)"' },
    context(root, controller.signal),
  )
  assert.equal(output.isError, true)
  assert.deepEqual(
    (output.meta as { evidence_complete?: boolean }).evidence_complete,
    false,
  )
})

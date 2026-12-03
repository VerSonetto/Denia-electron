/**
 * Retry folding: a retried model attempt must replace, not append to, the
 * abandoned partial answer. Both cold and incremental paths are checked,
 * including the batched rAF path used by the live transcript.
 *   node scripts/check-retry-fold.mjs
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'retry-fold-'))
const file = join(dir, 'fold.mjs')
await build({
  entryPoints: [fileURLToPath(new URL('../src/fold.ts', import.meta.url))],
  outfile: file,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  logLevel: 'silent',
})
const mod = await import(pathToFileURL(file).href)

let failed = 0
function check(label, actual, expected) {
  const a = JSON.stringify(actual)
  const e = JSON.stringify(expected)
  if (a !== e) {
    failed++
    console.log(`FAIL ${label}\n  actual   ${a}\n  expected ${e}`)
  } else {
    console.log(`ok   ${label}`)
  }
}

const start = { seq: 1, time: 1, type: 'turn-start', turn: 1 }
const step = { seq: 2, time: 2, type: 'step-start', turn: 1, step: 1 }
const chunk = (seq, time, payload) => ({
  seq,
  time,
  type: 'assistant-chunk',
  turn: 1,
  step: 1,
  chunk: payload,
})
const oldStart = chunk(3, 3, { type: 'block-start', index: 0, block_type: 'text' })
const oldDelta = chunk(4, 4, { type: 'text-delta', index: 0, text: 'OLD ANSWER' })
const retry = {
  seq: 5,
  time: 5,
  type: 'retry-attempt',
  turn: 1,
  step: 1,
  attempt: 1,
  code: 'server_error',
  message: 'upstream failed',
  delay_ms: 1200,
}
const newStart = chunk(6, 6, { type: 'block-start', index: 0, block_type: 'text' })
const newDelta = chunk(7, 7, { type: 'text-delta', index: 0, text: 'NEW ANSWER' })
const settle = {
  seq: 8,
  time: 8,
  type: 'assistant-message',
  turn: 1,
  step: 1,
  blocks: [{ type: 'text', text: 'NEW ANSWER' }],
}

const assistantOf = (nodes) => nodes.find((node) => node.kind === 'assistant')
const textsOf = (node) => node.blocks.filter((block) => block.kind === 'text').map((block) => block.text)

/* 1) The retry notice is visible while waiting, with no stale text. */
const waiting = mod.foldEvents([start, step, oldStart, oldDelta, retry])
const waitingNode = assistantOf(waiting)
check('retry notice is present', waitingNode.retry?.attempt, 1)
check('retry notice carries code', waitingNode.retry?.code, 'server_error')
check('abandoned blocks are cleared', textsOf(waitingNode), [])
check('retry-only node still counts as content', mod.assistantHasContent(waitingNode), true)

/* 2) First token of the next attempt clears the notice. */
const resumed = mod.applyEnvelope(waiting, newDelta)
const resumedNode = assistantOf(resumed)
check('retry notice clears on first delta', resumedNode.retry, undefined)
check('retry text starts from scratch', textsOf(resumedNode), ['NEW ANSWER'])

/* 3) Cold fold settles on the authoritative answer only. */
const cold = mod.foldEvents([start, step, oldStart, oldDelta, retry, newStart, newDelta, settle])
const coldNode = assistantOf(cold)
check('cold fold has one answer', textsOf(coldNode), ['NEW ANSWER'])
check('cold fold drops retry state after settle', coldNode.retry, undefined)
check('cold fold does not duplicate text', coldNode.blocks.filter((block) => block.kind === 'text').length, 1)

/* 4) Incremental path behaves identically. */
let incremental = mod.foldEvents([start, step])
for (const event of [oldStart, oldDelta, retry, newStart, newDelta, settle]) {
  incremental = mod.applyEnvelope(incremental, event)
}
const incrementalNode = assistantOf(incremental)
check('incremental fold has one answer', textsOf(incrementalNode), ['NEW ANSWER'])
check('incremental fold clears retry state', incrementalNode.retry, undefined)

/* 5) The batched rAF path must reset even when retry arrives in the same frame
      as buffered chunks (the buffer is flushed before the retry event). */
const batched = mod.applyEnvelopes(mod.foldEvents([start, step]), [
  oldStart,
  oldDelta,
  retry,
  newStart,
  newDelta,
])
const batchedNode = assistantOf(batched)
check('batched fold has one answer', textsOf(batchedNode), ['NEW ANSWER'])
check('batched fold clears retry state', batchedNode.retry, undefined)

if (failed > 0) {
  console.log(`\n${failed} check(s) failed`)
  process.exit(1)
}
console.log('\nall retry-fold checks passed')

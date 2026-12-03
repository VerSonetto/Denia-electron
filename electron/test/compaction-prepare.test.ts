// Preparation is the safety boundary: it decides what leaves the model's
// surface. These tests cover the two-turn compatibility floor, token-based
// extra retention, tool-call pairing, and iterative folding.

import assert from 'node:assert/strict'
import test from 'node:test'

import type { Envelope, SessionEvent } from '../src/core/wire.ts'
import { prepareCompaction } from '../src/agent/compaction/prepare.ts'
import { defaultCompactionSettings } from '../src/agent/compaction/settings.ts'

function log(events: SessionEvent[]): Envelope[] {
  return events.map((event, index) => ({ seq: index + 1, time: index + 1, ...event } as Envelope))
}

function turn(n: number, text = `turn-${n}`): SessionEvent[] {
  return [
    { type: 'user-message', text: `input-${n}`, injected: false },
    { type: 'turn-start', turn: n },
    { type: 'assistant-message', turn: n, step: 1, blocks: [{ type: 'text', text }] },
    { type: 'turn-end', turn: n, reason: { kind: 'completed' } },
  ]
}

/** Four surface messages per turn: prompt, call, result, answer. */
function toolTurn(n: number, payload = 'small'): SessionEvent[] {
  return [
    { type: 'user-message', text: `input-${n}`, injected: false },
    { type: 'turn-start', turn: n },
    {
      type: 'assistant-message',
      turn: n,
      step: 1,
      blocks: [{ type: 'tool-call', id: `call-${n}`, name: 'read_file', arguments: `{"path":"${payload}"}` }],
    },
    { type: 'tool-result', turn: n, step: 1, call_id: `call-${n}`, content: payload, is_error: false },
    { type: 'assistant-message', turn: n, step: 1, blocks: [{ type: 'text', text: `turn-${n}` }] },
    { type: 'turn-end', turn: n, reason: { kind: 'completed' } },
  ]
}

test('the newest two turns stay verbatim even when they exceed the token budget', () => {
  const events = log([...turn(1), ...turn(2), ...turn(3), ...turn(4)])
  const result = prepareCompaction(events, { settings: defaultCompactionSettings() })
  assert.equal(result.kind, 'ready')
  if (result.kind !== 'ready') return
  const { prepared } = result
  assert.deepEqual(
    prepared.keep.map((item) => item.message.content),
    ['input-3', 'turn-3', 'input-4', 'turn-4'],
  )
  assert.deepEqual(
    prepared.prefix.map((item) => item.message.content),
    ['input-1', 'turn-1', 'input-2', 'turn-2'],
  )
})

test('the token budget retains a whole extra turn when it can', () => {
  const payload = 'x'.repeat(40_000)
  const events = log([
    ...toolTurn(1, payload),
    ...toolTurn(2, payload),
    ...toolTurn(3, payload),
    ...toolTurn(4, payload),
  ])
  const result = prepareCompaction(events, {
    settings: { ...defaultCompactionSettings(), keepRecentTokens: 50_000 },
  })
  assert.equal(result.kind, 'ready')
  if (result.kind !== 'ready') return
  // The two-turn floor starts at turn 3; the budget reaches back into turn 2.
  assert.ok(
    result.prepared.prefix.some((item) => item.message.content === 'input-2'),
    'the token budget must summarize the start of turn 2',
  )
  assert.ok(
    result.prepared.keep.some((item) => item.message.content === 'turn-2'),
    'the rest of turn 2 stays verbatim',
  )
  assert.ok(
    result.prepared.prefix.length >= 4,
    'the expanded prefix still carries enough evidence for a useful summary',
  )
})

test('the cut never separates an assistant tool call from its result', () => {
  const events = log([
    ...turn(1),
    ...turn(2),
    { type: 'user-message', text: 'input-3', injected: false },
    { type: 'turn-start', turn: 3 },
    {
      type: 'assistant-message',
      turn: 3,
      step: 1,
      blocks: [{ type: 'tool-call', id: 'call-1', name: 'read_file', arguments: '{}' }],
    },
    { type: 'tool-result', turn: 3, step: 1, call_id: 'call-1', content: 'result', is_error: false },
    { type: 'turn-end', turn: 3, reason: { kind: 'completed' } },
    ...turn(4),
  ])
  const result = prepareCompaction(events, { settings: defaultCompactionSettings() })
  assert.equal(result.kind, 'ready')
  if (result.kind !== 'ready') return
  const firstKept = result.prepared.keep[0]!
  assert.notEqual(firstKept.message.role, 'tool')
  assert.equal(firstKept.message.role, 'user')
})

test('a previous summary is folded into the next prefix exactly once', () => {
  const first = log([...turn(1), ...turn(2), ...turn(3), ...turn(4)])
  const initial = prepareCompaction(first, { settings: defaultCompactionSettings() })
  assert.equal(initial.kind, 'ready')
  if (initial.kind !== 'ready') return

  const compaction: SessionEvent = {
    type: 'compaction-summary',
    turn: 4,
    step: 0,
    summary: 'SUMMARY-1',
    replaces_from: initial.prepared.replacesFrom,
    replaces_to: initial.prepared.replacesTo,
    keep_from: initial.prepared.keepFromSeq,
    method: 'soft',
  }
  const second = log([
    ...first.map((event) => ({ ...event })),
    compaction,
    ...turn(5),
    ...turn(6),
  ])
  const next = prepareCompaction(second, { settings: defaultCompactionSettings() })
  assert.equal(next.kind, 'ready')
  if (next.kind !== 'ready') return
  const summaries = next.prepared.prefix.filter((item) => item.synthetic === true)
  assert.equal(summaries.length, 1)
  assert.equal(summaries[0]!.message.content, 'SUMMARY-1')
  // The kept tail starts after the old boundary, never before it.
  assert.ok(next.prepared.keepFromSeq >= initial.prepared.keepFromSeq)
})

test('an already-covered window is a no-op, not an empty summary', () => {
  const first = log([...turn(1), ...turn(2), ...turn(3), ...turn(4)])
  const initial = prepareCompaction(first, { settings: defaultCompactionSettings() })
  assert.equal(initial.kind, 'ready')
  if (initial.kind !== 'ready') return
  const covered = log([
    ...first.map((event) => ({ ...event })),
    {
      type: 'compaction-summary',
      turn: 4,
      step: 0,
      summary: 'SUMMARY-1',
      replaces_from: initial.prepared.replacesFrom,
      replaces_to: initial.prepared.replacesTo,
      keep_from: initial.prepared.keepFromSeq,
      method: 'soft',
    },
  ])
  assert.deepEqual(
    prepareCompaction(covered, { settings: defaultCompactionSettings() }),
    { kind: 'nothing', reason: 'already-covered' },
  )
})

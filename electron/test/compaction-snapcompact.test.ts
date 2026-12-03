// Snapcompact is the only method that keeps discarded history readable
// without a model call. These tests defend its ordered layout, its lossy
// budgets, the text-only reader fallback, and payload persistence.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { ChatMessage } from '../src/core/wire.ts'
import {
  archiveLeadText,
  archiveParts,
  archiveTokenEstimate,
  archiveTextView,
  isSnapcompactArchive,
} from '../src/agent/compaction/archive.ts'
import {
  renderSnapcompactArchive,
  serializeArchiveTranscript,
} from '../src/agent/compaction/snapcompact.ts'
import {
  compactionPayloadName,
  loadCompactionPayload,
  saveCompactionPayload,
} from '../src/session/compaction-payload.ts'
import { SessionStore } from '../src/session/store.ts'

function messages(): ChatMessage[] {
  return [
    { role: 'user', content: 'FIRST USER GOAL' },
    {
      role: 'assistant',
      content: 'working',
      toolCalls: [{
        id: 'call-1',
        name: 'write_file',
        arguments: JSON.stringify({ path: 'src/a.ts', content: 'x'.repeat(3_000) }),
      }],
    },
    { role: 'tool', toolCallId: 'call-1', content: `HEAD ${'y'.repeat(5_000)} TAIL` },
    { role: 'assistant', content: 'done' },
    { role: 'user', content: 'SECOND USER GOAL' },
  ]
}

test('serialization caps tool calls and results while keeping both edges', () => {
  const text = serializeArchiveTranscript(messages())
  assert.ok(text.includes('¶user:\nFIRST USER GOAL'))
  assert.ok(text.includes('¶call:write_file('))
  assert.match(text, /ch elided/)
  assert.ok(text.includes('HEAD') && text.includes('TAIL'))
  assert.ok(text.length < 10_000)
})

test('a long archive keeps text edges, images the middle, and records dropped text', async () => {
  const archive = await renderSnapcompactArchive(
    [{ role: 'user', content: Array.from({ length: 80 }, (_, i) => `line-${i}`).join('\n') }],
    { width: 220, height: 70, fontSize: 8, lineHeight: 12, maxFrames: 2 },
  )
  assert.ok(archive, 'the renderer must produce an archive')
  if (!archive) return
  assert.ok(isSnapcompactArchive(archive))
  assert.ok(archive.frames.length > 0 && archive.frames.length <= 2)
  assert.ok(archive.textHead.length > 0)
  assert.ok(archive.textTail.length > 0)
  assert.ok(archive.truncatedChars > 0)
  for (const frame of archive.frames) {
    const png = Buffer.from(frame.data, 'base64')
    assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    assert.equal(frame.mime, 'image/png')
  }
  assert.ok(archiveTokenEstimate(archive, 'anthropic') > 0)
})

test('a text-only reader gets bounded text instead of archive images', async () => {
  const archive = await renderSnapcompactArchive(messages(), {
    width: 800,
    height: 200,
    fontSize: 10,
    lineHeight: 14,
    maxFrames: 4,
    retainedPrompts: ['FIRST USER GOAL', 'SECOND USER GOAL'],
  })
  assert.ok(archive)
  if (!archive) return
  const vision = archiveParts(archive, true)
  assert.ok(vision.some((part) => part.type === 'image'))
  assert.ok(vision.some((part) => part.type === 'text' && part.text.includes('FIRST USER GOAL')))

  const textOnly = archiveParts(archive, false)
  assert.ok(textOnly.every((part) => part.type === 'text'))
  const text = archiveTextView(archive, 200)
  assert.ok(text.length <= 200 + 100)
  assert.ok(text.trim().length > 0)
  assert.ok(archiveLeadText(archive).includes('HISTORY'))
})

test('a compaction payload round-trips through the session auxiliary store', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'denia-compaction-payload-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))
  const store = new SessionStore(home)
  const { id } = store.create(home)
  const payload = {
    version: 1,
    text: 'archived',
    textHead: 'head',
    textTail: 'tail',
    frames: [],
    retainedPrompts: [],
    truncatedChars: 0,
    createdAt: 1,
  }
  const payloadId = saveCompactionPayload(store, id, payload)
  assert.ok(compactionPayloadName(payloadId))
  assert.deepEqual(loadCompactionPayload(store, id, payloadId), payload)
  assert.equal(loadCompactionPayload(store, id, 'cmp_missing'), undefined)
  assert.equal(loadCompactionPayload(store, id, '../session'), undefined)

  // A referenced payload survives pruning; an orphan does not.
  store.append(id, {
    type: 'compaction-summary',
    turn: 1,
    step: 0,
    summary: 'archived',
    replaces_from: 1,
    replaces_to: 1,
    keep_from: 2,
    payload_id: payloadId,
  })
  assert.equal(store.pruneCompactionPayloads(id), 0)
  assert.deepEqual(loadCompactionPayload(store, id, payloadId), payload)

  const orphan = saveCompactionPayload(store, id, payload)
  assert.equal(store.pruneCompactionPayloads(id), 1)
  assert.equal(loadCompactionPayload(store, id, orphan), undefined)
})

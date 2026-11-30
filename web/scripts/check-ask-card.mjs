import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

const web = join(dirname(fileURLToPath(import.meta.url)), '..')
const bundle = join(web, 'node_modules', '.shots', 'ask-card.mjs')
mkdirSync(dirname(bundle), { recursive: true })
await build({
  stdin: {
    contents: `
      export { AskCard } from './components/AskCard'
      export { AskTranscriptRow } from './components/transcript/AskTranscriptRow'
      export { applyPendingAsk } from './ask'
      export { ApiError } from './api'
      export { foldEvents, groupTranscript } from './fold'
      export { setLocale } from './i18n'
    `,
    resolveDir: join(web, 'src'),
    loader: 'ts',
  },
  outfile: bundle, bundle: true, format: 'esm', platform: 'node', jsx: 'automatic',
  loader: { '.css': 'empty' }, external: ['react', 'react-dom', 'react/jsx-runtime'],
})

const dom = new JSDOM('<!doctype html><button id="composer">Composer</button><div id="root"></div>', {
  url: 'http://localhost', pretendToBeVisual: true,
})
for (const name of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'Node', 'navigator', 'localStorage']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: dom.window[name] })
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { default: React, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { AskCard, AskTranscriptRow, applyPendingAsk, ApiError, foldEvents, groupTranscript, setLocale } = await import(pathToFileURL(bundle).href)
setLocale('en')

const questions = [
  { id: 'scope', question: 'Choose a scope', options: [{ label: 'Small' }, { label: 'Large', recommended: true }], allowCustom: false },
  { id: 'extras', question: 'Which extras?', multiSelect: true, options: [{ label: 'Tests' }, { label: 'Docs' }], allowCustom: true },
  { id: 'notes', question: 'Any other notes?', allowCustom: false },
]
const startedAt = Date.now()
const request = { requestId: 'ask-fixture', questions, startedAt, timeoutMs: 300000 }
const composer = document.querySelector('#composer')
const root = createRoot(document.querySelector('#root'))
const ref = React.createRef()
const posts = []
const restoreFocus = () => composer.focus()
const onSettle = (answers, cancel) => new Promise((resolve, reject) => posts.push({ answers, cancel, resolve, reject }))
const render = (next = request) => act(() => root.render(React.createElement(AskCard, {
  key: next.requestId, ref, request: next, pendingCount: 2, onSettle, restoreFocus,
})))
const click = (element) => act(() => element.click())
const query = (selector) => document.querySelector(selector)
const key = (value, options = {}, target = document.activeElement) => act(() => {
  target.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options }))
})
const edit = (value) => act(() => {
  const input = query('textarea')
  Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value').set.call(input, value)
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
})
const primary = () => query('.ask-action.primary')
const title = () => query('.ask-question-title').textContent

try {
  composer.focus()
  await render()
  assert.equal(document.activeElement, composer, 'new requests must not steal focus')
  await key('1')
  assert.equal(query('[aria-pressed="true"]'), null, 'plain digits outside the panel must not select')
  assert.equal(primary().disabled, true)
  assert.match(query('.ask-dock-heading').textContent, /2 sets waiting/)
  assert.match(query('.ask-recommended').textContent, /Recommended/)
  await act(() => ref.current.focus())
  assert.equal(document.activeElement, query('.ask-editor-body'))
  await key('ArrowDown')
  assert.match(document.activeElement.textContent, /Small/)
  await key('2')
  assert.match(query('[aria-pressed="true"]').textContent, /Large/)
  assert.equal(title(), 'Choose a scope', 'selection does not jump before confirmation')
  await key('Enter', { ctrlKey: true })
  assert.equal(title(), 'Which extras?')
  await key('1')
  await key('2')
  await key('2', { repeat: true })
  assert.equal(document.querySelectorAll('[aria-pressed="true"]').length, 2)
  await key('3')
  assert.equal(document.activeElement, query('textarea'))
  await edit('  line one\nline two  ')
  await key('Enter', { ctrlKey: true, isComposing: true })
  await key('1')
  assert.equal(title(), 'Which extras?')
  assert.equal(document.querySelectorAll('[aria-pressed="true"]').length, 2)
  await key('Escape')
  assert.equal(document.activeElement, query('.ask-custom-toggle'))
  await key('Escape')
  assert.equal(query('.ask-editor').hidden, true)
  assert.equal(posts.length, 0, 'collapsing must not settle the request')
  await act(() => ref.current.focus())
  assert.equal(query('textarea').value, '  line one\nline two  ')
  await key('ArrowLeft')
  assert.equal(title(), 'Choose a scope')
  await key('3')
  assert.equal(query('[aria-pressed="true"]'), null, 'custom answers replace a single selection')
  await edit('Alternative')
  await key('Enter', { metaKey: true })
  assert.equal(title(), 'Any other notes?')
  assert.equal(query('textarea').hidden, false, 'free text has no extra open step')
  await click([...document.querySelectorAll('.ask-action')].find((button) => button.textContent === 'Skip'))
  assert.equal(primary().disabled, false)
  console.log('ok   scoped keys, single/multiple/custom drafts, explicit progression, skip and IME-safe collapse')

  await key('Enter', { ctrlKey: true })
  await key('Enter', { ctrlKey: true })
  assert.equal(posts.length, 1)
  const expected = [
    { id: 'scope', selected: [], custom: 'Alternative' },
    { id: 'extras', selected: ['Tests', 'Docs'], custom: 'line one\nline two' },
    { id: 'notes', selected: [], skipped: true },
  ]
  assert.deepEqual(posts[0].answers, expected)
  assert.equal(posts[0].cancel, false)
  await act(async () => posts[0].reject(new Error('offline')))
  assert.match(query('[role="alert"]').textContent, /draft is saved/)
  await click(primary())
  assert.deepEqual(posts[1].answers, expected)
  await act(async () => posts[1].resolve({ ok: true }))
  assert.equal(primary().disabled, true)

  await render({ ...request, requestId: 'another' })
  await click(query('.ask-dismiss'))
  assert.ok(query('.ask-confirm-strip'))
  assert.equal(posts.length, 2, 'dismissing must require confirmation')
  await key('Escape')
  assert.equal(query('.ask-confirm-strip'), null)
  assert.equal(query('.ask-editor').hidden, false)
  await click(query('.ask-dismiss'))
  await click(query('.ask-action.danger'))
  assert.deepEqual(posts[2].answers, [])
  assert.equal(posts[2].cancel, true)
  await act(async () => posts[2].reject(new ApiError('ask/not-found', 'already closed', 404)))
  assert.equal(query('[role="alert"]'), null, 'an already-settled request should wait for history, not offer duplicate retries')

  await render({ ...request, requestId: 'expired', startedAt: 1 })
  assert.equal(query('.ask-choice').disabled, true)
  assert.match(query('.ask-dock-timer').textContent, /Timed out|Expired/i)
  console.log('ok   one submission in flight, retry preserves draft, explicit cancellation and expired requests')

  const asked = { type: 'ask-requested', request_id: request.requestId, call_id: 'call-a', questions, time: startedAt, timeout_ms: request.timeoutMs, seq: 1 }
  const parallel = { ...asked, request_id: 'parallel', call_id: 'call-b', seq: 2 }
  const resolution = { outcome: 'answered', answers: expected }
  const settled = { type: 'ask-resolved', request_id: request.requestId, resolution, seq: 3, time: startedAt + 10 }
  const queue = new Map()
  for (const event of [asked, parallel, settled]) applyPendingAsk(queue, event)
  assert.deepEqual([...queue.keys()], ['parallel'])
  applyPendingAsk(queue, { type: 'turn-end' })
  assert.equal(queue.size, 0)
  const nodes = foldEvents([asked, settled, { type: 'tool-result', call_id: 'call-a', name: 'ask', content: '', is_error: false, seq: 4 }])
  assert.equal(nodes.length, 1, 'orphan requests and their later tool result stay on the same row')
  assert.equal(nodes[0].ask.resolution, resolution)
  const closed = foldEvents([
    { type: 'turn-start', turn: 1, time: startedAt, seq: 1 },
    { ...asked, seq: 2 }, { ...settled, seq: 3 },
    { type: 'tool-call', call_id: 'read-one', name: 'read_file', arguments: '{}', seq: 4 },
    { type: 'assistant-message', turn: 1, step: 2, blocks: [{ type: 'text', text: 'Done' }], seq: 5 },
    { type: 'turn-end', turn: 1, time: startedAt + 20, reason: { kind: 'completed' }, seq: 6 },
  ])
  const rows = groupTranscript(closed)
  assert.equal(rows[0].node?.ask?.resolution, resolution, 'completed conversation keeps the human decision in view')
  assert.equal(rows.find((row) => row.kind === 'overview')?.toolCount, 1)
  await act(() => ref.current.focus())
  await act(() => root.render(React.createElement(AskTranscriptRow, { ask: nodes[0].ask, running: false })))
  assert.equal(document.activeElement, composer, 'settlement returns focus if it remains in Ask')
  assert.equal(query('details').open, false)
  await click(query('summary'))
  assert.equal(query('details').open, true)
  assert.match(query('.ask-history-body').textContent, /Alternative.*Tests.*Docs.*line one\nline two.*Skipped/)
  console.log('ok   pending requests project from the stream and settled answers remain expandable in history')
} finally {
  await act(() => root.unmount())
  dom.window.close()
}

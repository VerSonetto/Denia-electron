import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

const web = fileURLToPath(new URL('..', import.meta.url))
const shots = join(web, 'node_modules', '.shots')
mkdirSync(shots, { recursive: true })
const output = join(shots, 'composer-context.mjs')
await build({ entryPoints: [join(web, 'src/features/conversation/composerContext.ts')],
  outfile: output, bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
const context = await import(pathToFileURL(output).href)
// 产品只保留跨会话引用：当前对话的消息行不再提供引用入口或片段引用 API。
assert.equal('buildMessageContextQuote' in context, false, 'Current-dialogue message quotes must stay removed')
assert.equal(context.sameProjectPath('D:\\Denia\\', 'd:/denia'), true)
assert.equal(context.sameProjectPath('D:/', 'd:\\'), true)
assert.equal(context.sameProjectPath('\\\\host\\share\\', '//HOST/share'), true)
assert.equal(context.sameProjectPath('/Code', '/code'), false)
assert.equal(context.sameProjectPath('/a', '/a/b'), false)
assert.equal(context.sameProjectPath(null, null), false)
assert.equal(context.utf8Prefix('中文😀abc', 7), '中文')
assert.equal(context.utf8Prefix('中文😀abc', 10), '中文😀')

const session = { id: 'source', cwd: 'D:/Denia', title: '参考会话', excerpt: null, created_at: 1 }
const event = (seq, data) => ({ seq, time: seq, ...data })
const events = [
  event(1, { type: 'system-prompt', text: 'PRIVATE SYSTEM', turn: 1, step: 1 }),
  event(2, { type: 'user-message', text: '用户问题' }),
  event(3, { type: 'user-message', text: 'PRIVATE INJECTION', injected: true }),
  event(4, { type: 'assistant-message', blocks: [
    { type: 'reasoning', text: 'PRIVATE REASONING' },
    { type: 'text', text: '回答内容' },
    { type: 'tool-call', name: 'bash', arguments: 'PRIVATE ARGUMENTS', id: 'call' },
  ], turn: 1, step: 1 }),
  event(5, { type: 'tool-result', content: 'PRIVATE TOOL', call_id: 'call' }),
  event(6, { type: 'compaction-summary', summary: 'PRIVATE SUMMARY' }),
  event(7, { type: 'user-message', text: 'Plain question', quoted: [{ title: 'Ignored', text: 'PRIVATE NESTED QUOTE' }] }),
]
const dialogue = context.extractDialogueMessages(events)
const quote = context.buildSessionContextQuote(session, dialogue, { kind: 'recent', hasMoreBefore: false })
assert.equal(quote.id, 'session:source')
assert.match(quote.title, /参考会话/)
assert.doesNotMatch(quote.text, /D:\/Denia|Session: source/)
assert.deepEqual(dialogue.map(({ seq, role }) => [seq, role]), [[2, 'user'], [4, 'assistant'], [7, 'user']])
assert.match(quote.text, /用户问题/)
assert.match(quote.text, /回答内容/)
assert.doesNotMatch(quote.text, /PRIVATE/)
context.validateContextQuotes([quote])
assert.throws(() => context.buildSessionContextQuote(session, context.extractDialogueMessages([events[0]]), { kind: 'recent', hasMoreBefore: false }), /没有可引用/)
assert.equal(context.isSessionInReferenceScope({ ...session, project_id: 'here', cwd: 'D:/other-root' }, 'here', 'D:/Denia'), true)
assert.equal(context.isSessionInReferenceScope({ ...session, project_id: 'other' }, 'here', 'D:/Denia'), false)
const huge = context.buildSessionContextQuote({ ...session, title: '标题😀'.repeat(100) }, [
  { seq: 1, role: 'user', text: '旧问题'.repeat(30000) },
  { seq: 2, role: 'assistant', text: '最近回答😀' },
], { kind: 'recent', hasMoreBefore: true })
assert.ok(Buffer.byteLength(huge.text) <= 64 * 1024)
assert.ok(Buffer.byteLength(huge.title) <= 200)
assert.ok(huge.text.endsWith('最近回答😀'))
assert.match(huge.text, /内容已省略/)
assert.doesNotMatch(huge.text, /旧问题|\uFFFD/)
const longRecent = context.buildSessionContextQuote(session, [{ seq: 8, role: 'assistant', text: '开头' + '😀'.repeat(18000) }], { kind: 'recent', hasMoreBefore: false })
assert.match(longRecent.text, /助手 · #8\n开头/)
assert.match(longRecent.text, /消息过长/)
context.validateContextQuotes([longRecent])
const picked = context.buildSessionContextQuote(session, [dialogue[2], dialogue[0]], { kind: 'selected' })
assert.equal(picked.text, '### 用户 · #2\n用户问题\n\n### 用户 · #7\nPlain question')
assert.throws(() => context.validateQuoteCommand('/goal meaningful goal', [quote]), /不会发送/)
assert.throws(() => context.validateQuoteCommand('/plan', [quote]), /不会发送/)
assert.doesNotThrow(() => context.validateQuoteCommand('/plan do work', [quote]))
assert.throws(() => context.validateContextQuotes(Array(33).fill(quote)), /32/)
assert.throws(() => context.validateContextQuotes([{ ...quote, text: 'x'.repeat(65536) + ' ' }]), /64 KiB/)
context.validateContextQuotes([huge])
assert.throws(() => context.validateContextQuotes([{ ...quote, text: '中'.repeat(22000) }]), /64 KiB/)
assert.throws(() => context.validateContextQuotes([{ ...quote, title: '中'.repeat(67) }]), /200/)
assert.throws(() => context.validateContextQuotes([{ ...quote, text: '   ' }]), /非空/)
assert.throws(() => context.validateContextQuotes(Array.from({ length: 5 }, () => ({ ...quote, text: 'a'.repeat(60000) }))), /256 KiB/)
console.log('ok   project scope, dialogue-only session quotes, UTF-8 truncation and quote budgets')

const dom = new JSDOM('<body><div id="editor"></div><button>menu</button></body>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'Node', 'HTMLElement']) globalThis[key] = dom.window[key]
const editorOutput = join(shots, 'composer-context-editor.mjs')
await build({ entryPoints: [join(web, 'src/pages/editor.ts')], outfile: editorOutput,
  bundle: true, platform: 'node', format: 'esm', logLevel: 'silent' })
const editorApi = await import(pathToFileURL(editorOutput).href)
const editor = document.getElementById('editor')
editorApi.renderDraft(editor, 'before /plan after', new Map([['plan', 'command']]))
editorApi.selectRange(editor, 7, 12)
assert.deepEqual(editorApi.selectionOffsetsIn(editor), { start: 7, end: 12 })
assert.equal(editorApi.caretOffsetIn(editor), 7)
editorApi.setCaretOffset(editor, 17)
assert.deepEqual(editorApi.selectionOffsetsIn(editor), { start: 17, end: 17 })
const outsideRange = document.createRange()
outsideRange.selectNodeContents(document.querySelector('button'))
window.getSelection().removeAllRanges()
window.getSelection().addRange(outsideRange)
assert.deepEqual(editorApi.selectionOffsetsIn(editor), { start: 18, end: 18 })
assert.equal(editorApi.caretOffsetIn(editor), 0)
editor.replaceChildren(document.createTextNode('one'), document.createElement('br'), document.createTextNode('two'))
editorApi.selectRange(editor, 1, 6)
assert.deepEqual(editorApi.selectionOffsetsIn(editor), { start: 1, end: 6 })
dom.window.close()
console.log('ok   add-context snapshots preserve selection ranges, slash chips and multiline offsets')

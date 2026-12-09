/**
 * 三种对话过程展示模式的滚动跟随回归网。
 *
 *   node scripts/check-follow-modes.mjs
 *
 * 「详细」模式的思考框早就有内层吸底跟随;本脚本钉住另外两种模式补上的是
 * **同一个引擎、同一套语义**,而不是一份参数略异的复制:
 *   1) standard 的工作步骤组体与 tool-group 的分组体都真的挂上了跟随
 *      (可观察证据:引擎在挂载时写入 overflow-anchor:none);
 *   2) 运行中首次展开对齐到底(看最新),结束后手动展开从顶部读(看历史);
 *   3) 运行中内容长高会跟上;读者在框内上翻即脱跟,内容再长也不抢位置;
 *      回到底部才恢复;
 *   4) 运行结束后的容器不再主动移动位置(与 detailed 的结束态一致);
 *   5) tool-group 只在运行中成为滚动框(静态表现不变);
 *   6) 三个组件都经 FollowingBody 复用 useFollow,没有各自 new 一份。
 *
 * jsdom 没有布局引擎(scrollHeight/clientHeight 恒 0),所以给 HTMLElement
 * 原型注入可控几何,默认值 1000/400(可滚一屏),再按用例长高。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

const here = dirname(fileURLToPath(import.meta.url))
const webRoot = join(here, '..')
const src = join(webRoot, 'src')

const bundle = join(webRoot, 'node_modules', '.shots', 'follow-modes.mjs')
await build({
  stdin: {
    contents: `
      export { ProcessGroup } from './components/transcript/ProcessGroupRow'
      export { ToolGroup } from './components/transcript/ToolGroupRow'
      export { ThinkRow } from './components/transcript/ThinkRow'
      export { setConversationFoldMode } from './features/conversation/foldMode'
    `,
    resolveDir: src,
    sourcefile: 'follow-modes-entry.tsx',
    loader: 'tsx',
  },
  outfile: bundle,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
  loader: { '.css': 'empty' },
  logLevel: 'silent',
})

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const g = dom.window
for (const key of [
  'window', 'document', 'navigator', 'location', 'history', 'HTMLElement', 'Element', 'Node',
  'Event', 'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle',
  'localStorage', 'sessionStorage', 'SVGElement', 'SVGSVGElement', 'WheelEvent',
]) {
  try {
    globalThis[key] = g[key]
  } catch {
    /* 只读全局跳过 */
  }
}
// 帧回调与 hook 内的 performance.now 必须同域(见 check-follow.mjs 同款处理)。
globalThis.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 16)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.IS_REACT_ACT_ENVIRONMENT = true

// 可控几何:默认每个元素可滚一屏,用例里按需长高。
const geometry = new WeakMap()
function geo(element) {
  let state = geometry.get(element)
  if (!state) {
    state = { scrollHeight: 1000, clientHeight: 400, scrollTop: 0 }
    geometry.set(element, state)
  }
  return state
}
Object.defineProperties(g.HTMLElement.prototype, {
  scrollHeight: { configurable: true, get() { return geo(this).scrollHeight } },
  clientHeight: { configurable: true, get() { return geo(this).clientHeight } },
  scrollTop: {
    configurable: true,
    get() { return geo(this).scrollTop },
    set(value) {
      const state = geo(this)
      state.scrollTop = Math.max(0, Math.min(value, Math.max(0, state.scrollHeight - state.clientHeight)))
    },
  },
})

const React = await import('react')
const { act } = React
const { createRoot } = await import('react-dom/client')
const { ProcessGroup, ToolGroup, ThinkRow, setConversationFoldMode } =
  await import(pathToFileURL(bundle).href)
const element = React.createElement

let failed = 0
const ok = (label) => console.log(`ok   ${label}`)
const fail = (label, detail) => {
  failed++
  console.log(`FAIL ${label}${detail ? `\n     ${detail}` : ''}`)
}
const near = (a, b, tolerance = 1.5) => Math.abs(a - b) <= tolerance
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const frames = (count) => new Promise((resolve) => setTimeout(resolve, count * 16 + 10))

const host = document.getElementById('root')
const root = createRoot(host)
const tool = (callId, done) => ({
  kind: 'tool',
  callId,
  name: 'bash',
  args: JSON.stringify({ command: `pnpm task-${callId}` }),
  ...(done ? { result: { content: 'ok', isError: false } } : {}),
})

async function render(node) {
  await act(async () => {
    root.render(node)
    await settle()
  })
}

/** 点击展开钮(真的走组件的 onClick,而不是直接调用 setState)。 */
async function openHead(selector) {
  const head = host.querySelector(selector)
  assert.ok(head, `missing clickable head: ${selector}`)
  await act(async () => {
    head.dispatchEvent(new g.MouseEvent('click', { bubbles: true }))
    await settle()
  })
}

/** 内容长高 + 一次 DOM 变更(引擎靠 MutationObserver 唤醒)。 */
async function grow(scroller, scrollHeight) {
  geo(scroller).scrollHeight = scrollHeight
  scroller.appendChild(g.document.createTextNode('more'))
  await settle()
}

function anchored(scroller) {
  return scroller.style.getPropertyValue('overflow-anchor') === 'none'
}

async function resetTree() {
  await act(async () => {
    root.render(null)
    await settle()
  })
}

await act(async () => setConversationFoldMode('standard'))

/* ---------- standard:运行中的工作步骤组 ---------- */
{
  await render(element(ProcessGroup, {
    row: { kind: 'process-group', nodes: [tool('run', false)], running: true },
  }))
  await openHead('.work-process-head')
  const body = host.querySelector('.work-process-body')
  assert.ok(body, 'standard 运行组展开后应有 .work-process-body')
  if (anchored(body)) ok('standard 运行组:工作步骤体挂上了跟随引擎(overflow-anchor:none)')
  else fail('standard 运行组未挂跟随', `style=${body.getAttribute('style') ?? '(none)'}`)
  if (near(geo(body).scrollTop, 600)) ok('standard 运行组:首次展开对齐到底部(看最新)')
  else fail('standard 运行组首次展开未对齐底部', `scrollTop=${geo(body).scrollTop}`)

  // 内容长高:弹簧逐帧跟上(不是同一任务里瞬移)。
  await grow(body, 1600)
  await frames(100)
  if (near(geo(body).scrollTop, 1200)) ok('standard 运行组:内容长高后跟随到新底')
  else fail('standard 运行组未跟随增长', `scrollTop=${geo(body).scrollTop} floor=1200`)

  // 读者在框内上翻:脱跟,之后内容再长也不抢位置。
  geo(body).scrollTop = 700
  body.dispatchEvent(new g.WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }))
  body.dispatchEvent(new g.Event('scroll'))
  await settle()
  await grow(body, 2600)
  await frames(20)
  if (near(geo(body).scrollTop, 700)) ok('standard 运行组:上翻脱跟后内容增长不抢位置')
  else fail('standard 运行组脱跟后仍被拉走', `scrollTop=${geo(body).scrollTop}`)

  // 读者滚回底部:恢复跟随。
  geo(body).scrollTop = 2600 - 400
  body.dispatchEvent(new g.Event('scroll'))
  await settle()
  await grow(body, 3100)
  await frames(100)
  if (near(geo(body).scrollTop, 2700)) ok('standard 运行组:回到底部后恢复跟随')
  else fail('standard 运行组未恢复跟随', `scrollTop=${geo(body).scrollTop} floor=2700`)
  await resetTree()
}

/* ---------- standard:已结束的工作步骤组(历史展开) ---------- */
{
  await render(element(ProcessGroup, {
    row: { kind: 'process-group', nodes: [tool('done', true)], running: false },
  }))
  await openHead('.work-process-head')
  const body = host.querySelector('.work-process-body')
  assert.ok(body)
  if (anchored(body)) ok('standard 历史组:同一引擎仍挂在容器上(可回底恢复)')
  else fail('standard 历史组未挂跟随引擎')
  if (geo(body).scrollTop === 0) ok('standard 历史组:展开从顶部开始读,不抢位置')
  else fail('standard 历史组被对齐到底', `scrollTop=${geo(body).scrollTop}`)
  await grow(body, 2400)
  await frames(20)
  if (geo(body).scrollTop === 0) ok('standard 历史组:内容变化不主动移动读者')
  else fail('standard 历史组结束后仍在动位置', `scrollTop=${geo(body).scrollTop}`)
  await resetTree()
}

/* ---------- tool-group:运行中的分组体 ---------- */
{
  await render(element(ToolGroup, {
    row: { kind: 'tool-group', group: 'terminal', tools: [tool('a', true), tool('b', false)] },
  }))
  await openHead('.tool-group .disc-head')
  const body = host.querySelector('.tool-group-children')
  assert.ok(body)
  if (body.classList.contains('tool-group-running')) ok('tool-group 运行组:容器带运行态标记(用于高度上限)')
  else fail('tool-group 运行组缺少运行态标记', body.className)
  if (anchored(body)) ok('tool-group 运行组:分组体挂上了跟随引擎(overflow-anchor:none)')
  else fail('tool-group 运行组未挂跟随')
  if (near(geo(body).scrollTop, 600)) ok('tool-group 运行组:首次展开对齐到底部')
  else fail('tool-group 运行组首次展开未对齐底部', `scrollTop=${geo(body).scrollTop}`)
  await resetTree()
}

/* ---------- tool-group:已结束的分组(静态表现不变) ---------- */
{
  await render(element(ToolGroup, {
    row: { kind: 'tool-group', group: 'terminal', tools: [tool('x', true), tool('y', true)] },
  }))
  await openHead('.tool-group .disc-head')
  const body = host.querySelector('.tool-group-children')
  assert.ok(body)
  if (!body.classList.contains('tool-group-running')) ok('tool-group 历史组:不套运行态高度上限')
  else fail('tool-group 历史组被当成运行态', body.className)
  if (geo(body).scrollTop === 0) ok('tool-group 历史组:展开从顶部开始读')
  else fail('tool-group 历史组被对齐到底', String(geo(body).scrollTop))
  await grow(body, 2400)
  await frames(20)
  if (geo(body).scrollTop === 0) ok('tool-group 历史组:内容变化不主动移动读者')
  else fail('tool-group 历史组结束后仍在动位置', `scrollTop=${geo(body).scrollTop}`)
  await resetTree()
}

/* ---------- detailed:思考框仍是同一套(重构回归) ---------- */
{
  await render(element(ThinkRow, { text: '思考内容\n第二行', streaming: true }))
  await openHead('.disc-row .disc-head')
  const body = host.querySelector('.think-content')
  assert.ok(body)
  if (anchored(body)) ok('detailed 思考框:仍经 FollowingBody 挂跟随')
  else fail('detailed 思考框重构后没挂跟随')
  if (near(geo(body).scrollTop, 600)) ok('detailed 思考框:流式展开对齐到底部')
  else fail('detailed 思考框流式展开未对齐底部', `scrollTop=${geo(body).scrollTop}`)
  await resetTree()

  await render(element(ThinkRow, { text: '历史思考', streaming: false }))
  await openHead('.disc-row .disc-head')
  const settled = host.querySelector('.think-content')
  if (geo(settled).scrollTop === 0) ok('detailed 思考框:流式结束后展开从顶部读')
  else fail('detailed 思考框结束后被对齐到底', String(geo(settled).scrollTop))
  await resetTree()
}

/* ---------- 结构:三处共用同一实现,没有各写一份 ---------- */
{
  const rows = ['ThinkRow.tsx', 'ProcessGroupRow.tsx', 'ToolGroupRow.tsx']
  for (const file of rows) {
    const source = readFileSync(join(src, 'components', 'transcript', file), 'utf8')
    assert.match(source, /FollowingBody/, `${file} 应复用 FollowingBody`)
    assert.doesNotMatch(source, /import\s*\{[^}]*useFollow[^}]*\}\s*from/, `${file} 不应直接 import useFollow`)
  }
  const following = readFileSync(join(src, 'components', 'transcript', 'FollowingBody.tsx'), 'utf8')
  assert.match(
    following,
    /useFollow\(ref, \{ active, alignOnAttach, stickOnMount: alignOnAttach \}\)/,
    'FollowingBody 应把 active / alignOnAttach 原样交给 useFollow,并按挂载态定初始归属',
  )
  ok('三种模式共用 FollowingBody → useFollow:同一触发/停止/恢复语义')

  const css = readFileSync(join(src, 'styles', 'conversation.css'), 'utf8')
  assert.match(css, /\.tool-group-children\.tool-group-running\s*\{[^}]*max-height/, '运行中的 tool-group 应有高度上限')
  assert.match(css, /\.tool-group-children\.tool-group-running\s*\{[^}]*overflow-y:\s*auto/, '运行中的 tool-group 应成为滚动框')
  assert.doesNotMatch(css, /\n\.tool-group-children\s*\{/, '非运行态不应有独立的高度/滚动规则')
  assert.match(css, /\.work-process-body\s*\{[^}]*max-height/, '工作步骤体保持原有高度上限')
  ok('CSS:运行中的分组体与工作步骤体同一档高度;历史组静态表现不变')
}

await act(async () => root.unmount())
console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
// 引擎的 rAF 循环与 jsdom 定时器会挂住事件循环,显式收尾。
// 先退出再关窗口:close() 自身的清理异常会改写进程退出码。
process.exit(failed === 0 ? 0 : 1)

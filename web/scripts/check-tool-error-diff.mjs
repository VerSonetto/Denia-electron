/**
 * 失败/被拒绝的文件工具行不得把它"本来想写的内容"渲染成已应用的绿色 diff:
 *   node scripts/check-tool-error-diff.mjs
 *
 * 权限拒绝（只读沙箱）只产生 tool-result(error)，文件从未落盘。行的头部已经
 * 显示错误，展开后还必须继续显示错误与尝试的输入，而不是 +N/−N 的变更卡片。
 * 成功调用仍然要显示 diff —— 修复不能把正常路径一起关掉。
 */
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const webRoot = join(here, '..')
const srcRoot = join(webRoot, 'src')
const outDir = join(webRoot, 'node_modules', '.shots')
mkdirSync(outDir, { recursive: true })
const bundle = join(outDir, 'tool-error-diff.mjs')

await build({
  entryPoints: [join(srcRoot, 'components', 'transcript', 'ToolRow.tsx')],
  outfile: bundle,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
  logLevel: 'silent',
  loader: { '.css': 'empty' },
})

const { JSDOM } = await import('jsdom')
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
const g = dom.window
for (const k of [
  'window', 'document', 'navigator', 'location', 'history', 'HTMLElement', 'Element', 'Node',
  'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'EventTarget', 'MutationObserver',
  'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'matchMedia',
  'localStorage', 'sessionStorage', 'DOMParser', 'Blob', 'URL', 'CSS', 'SVGSVGElement',
  'ResizeObserver',
]) {
  try { globalThis[k] = g[k] } catch { /* 只读全局跳过 */ }
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true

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
function ok(label) { console.log(`ok   ${label}`) }
function fail(label, detail) {
  failed++
  console.log(`FAIL ${label}${detail ? `\n  ${detail}` : ''}`)
}

const React = (await import('react')).default
const { createRoot } = await import('react-dom/client')
const { act } = await import('react')
const mod = await import(`${pathToFileURL(bundle).href}?t=${Date.now()}`)
const H = React.createElement
const doc = g.document
const rootEl = doc.getElementById('root')
const root = createRoot(rootEl)
const settle = () => new Promise((r) => setTimeout(r, 40))

const args = JSON.stringify({ path: 'blocked.txt', content: 'nope' })
const denied = {
  kind: 'tool',
  callId: 'call-1',
  name: 'write_file',
  args,
  result: {
    content: '[工具错误] 当前为只读沙箱:写操作与有写副作用的命令已被拒绝;请只做阅读与分析,或请用户切换权限模式。',
    isError: true,
  },
}
const applied = {
  kind: 'tool',
  callId: 'call-2',
  name: 'write_file',
  args,
  result: { content: '已写入 blocked.txt（4 字节）。', isError: false },
}

async function render(node) {
  await act(async () => {
    root.render(H(mod.ToolRow, { node }))
    await settle()
  })
}
async function expand() {
  const head = rootEl.querySelector('.disc-head')
  const title = head?.querySelector('.title') ?? head
  await act(async () => {
    title?.dispatchEvent(new g.window.MouseEvent('click', { bubbles: true }))
    await settle()
  })
}

/* ---- 1) 权限拒绝:错误可见,diff 不出现 ---- */
await render(denied)
if (!rootEl.querySelector('.dot.err')) fail('拒绝行显示错误点', rootEl.innerHTML.slice(0, 300))
else ok('拒绝行显示错误点')
check('拒绝行收起态不渲染 diff', rootEl.querySelectorAll('.diff-card').length, 0)
check('拒绝行收起态不渲染 diff 统计', rootEl.querySelectorAll('.diff-stat').length, 0)

await expand()
const errorOutput = rootEl.querySelector('.code-card pre.err')
check('展开后显示原始错误', errorOutput?.textContent, denied.result.content)
check('展开后仍不渲染 diff', rootEl.querySelectorAll('.diff-card').length, 0)
check('展开后仍不渲染 diff 统计', rootEl.querySelectorAll('.diff-stat').length, 0)
const inputCard = rootEl.querySelector('.code-card pre:not(.err)')
check('展开后仍展示尝试的输入', inputCard?.textContent?.includes('blocked.txt') ?? false, true)
const banner = [...rootEl.querySelectorAll('.code-card .banner')].map((el) => el.textContent?.trim())
check('输入与错误各自成块', banner, ['in', 'outerror'])

/* ---- 2) 成功调用:diff 保持原样 ---- */
// 先卸载，避免行组件的 open 状态从上一条案例带过来（同位置 render 会复用实例）。
await act(async () => {
  root.render(null)
  await settle()
})
await render(applied)
check('成功行不显示错误点', rootEl.querySelectorAll('.dot.err').length, 0)
await expand()
check('成功行展开后有 diff', rootEl.querySelectorAll('.diff-card').length, 1)
check('成功行 diff 统计(头部 + 卡片)', rootEl.querySelectorAll('.diff-stat').length, 2)
check('成功行没有错误输出', rootEl.querySelector('.code-card pre.err'), null)

console.log('')
if (failed > 0) {
  console.log(`✗ ${failed} 项失败`)
  process.exit(1)
}
console.log('✓ 失败工具行的 diff 展示检查全部通过')

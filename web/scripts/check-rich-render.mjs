/**
 * Markdown 渲染器的能力开关回归:```svg / ```denia-ui / 独立 <svg> 片段在各开关下
 * 到底渲染成什么。
 *   node scripts/check-rich-render.mjs
 *
 * 纯函数测试(清洗、规格解析)在 check-rich-rendering.mjs 里;sanity 之外还需要
 * 这一层,因为最容易回归的是**接线**:围栏语言认错、开关没接上、流式期间过早
 * 渲染。这里把 MarkdownText 真渲染到 jsdom 里,断言最终 DOM。
 */
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { JSDOM } from 'jsdom'
import { build } from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const webRoot = join(here, '..')
const outDir = join(webRoot, 'node_modules', '.shots')
mkdirSync(outDir, { recursive: true })

// React 渲染需要真正的 DOM 全局;垫片与 repro-headless.mjs 同源,只补这些。
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
  pretendToBeVisual: true,
})
for (const key of [
  'window', 'document', 'navigator', 'location', 'history', 'HTMLElement', 'Element', 'Node',
  'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'EventTarget', 'MutationObserver',
  'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame', 'DOMParser', 'XMLSerializer',
  'NodeFilter', 'SVGElement', 'DocumentFragment',
]) {
  try {
    globalThis[key] = dom.window[key]
  } catch {
    /* read-only globals differ per Node version */
  }
}
globalThis.window = dom.window
globalThis.IS_REACT_ACT_ENVIRONMENT = false
dom.window.matchMedia ??= () => ({
  matches: false,
  media: '',
  addEventListener() {},
  removeEventListener() {},
})
dom.window.HTMLElement.prototype.scrollIntoView = () => {}

const bundle = join(outDir, 'rich-render.mjs')
await build({
  // 用一个临时入口把组件图打进来:MarkdownText 依赖 CSS 与 shiki 的懒加载,
  // 打包后这些在 jsdom 里会被绕过(样式不参与断言)。
  stdin: {
    contents: `
      export { MarkdownText } from './src/markdown/MarkdownText.tsx'
      export { parseUiSpec } from './src/markdown/uiSpec.ts'
    `,
    resolveDir: webRoot,
    loader: 'tsx',
  },
  outfile: bundle,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  jsx: 'automatic',
  // React 必须是同一个实例:Hook 依赖模块内的 current dispatcher,打包进
  // 第二份 React 会让所有 useState/useRef 直接报 "Invalid hook call"。
  external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
  loader: { '.css': 'empty' },
  logLevel: 'silent',
  define: { 'process.env.NODE_ENV': '"development"' },
})

const [{ MarkdownText }, React, { createRoot }] = await Promise.all([
  import(`${new URL(`file://${bundle.replace(/\\/g, '/')}`).href}?t=${Date.now()}`),
  import('react'),
  import('react-dom/client'),
])

const labels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' }

async function render(element) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  root.render(element)
  // React 18 的并发渲染在 act 环境外需要让出一轮事件循环。
  await new Promise((resolve) => setTimeout(resolve, 30))
  const html = host.innerHTML
  root.unmount()
  host.remove()
  return html
}

let failed = 0
function check(label, condition, detail) {
  if (condition) {
    console.log(`ok   ${label}`)
    return
  }
  failed++
  console.log(`FAIL ${label}${detail === undefined ? '' : `\n  ${detail}`}`)
}

const SVG_FENCE = '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>\n```'
const UI_FENCE = '```denia-ui\n{"mode":"static","children":[{"kind":"text","text":"界面内容"}]}\n```'

/* 1) SVG 围栏:开关打开渲染成图,关闭按代码块。 */
const svgOn = await render(React.createElement(MarkdownText, {
  text: SVG_FENCE, labels, features: { svg: true, visualUi: false },
}))
check('```svg 在开关打开时渲染为图像容器', svgOn.includes('md-svg'), svgOn.slice(0, 400))
check('```svg 的图像里保留了 rect', svgOn.includes('<rect'), svgOn.slice(0, 400))
check('```svg 渲染后不再是代码块', !svgOn.includes('md-code-block'), svgOn.slice(0, 400))

const svgOff = await render(React.createElement(MarkdownText, {
  text: SVG_FENCE, labels, features: { svg: false, visualUi: false },
}))
check('```svg 开关关闭时退回代码块', svgOff.includes('md-code-block'), svgOff.slice(0, 300))
check('```svg 开关关闭时不出现图像容器', !svgOff.includes('md-svg'), svgOff.slice(0, 300))

/* 2) 可视化界面:开关打开渲染,关闭按代码块。 */
const uiOn = await render(React.createElement(MarkdownText, {
  text: UI_FENCE, labels, features: { svg: true, visualUi: true },
}))
check('```denia-ui 在开关打开时渲染为界面', uiOn.includes('md-ui'), uiOn.slice(0, 400))
check('```denia-ui 渲染出规格正文', uiOn.includes('界面内容'), uiOn.slice(0, 400))

const uiOff = await render(React.createElement(MarkdownText, {
  text: UI_FENCE, labels, features: { svg: true, visualUi: false },
}))
check('```denia-ui 开关关闭时退回代码块', uiOff.includes('md-code-block'), uiOff.slice(0, 300))
check('```denia-ui 开关关闭时不出现界面容器', !uiOff.includes('md-ui'), uiOff.slice(0, 300))

/* 3) 畸形规格:整体降级成代码块,不渲染半截界面。 */
const badUi = await render(React.createElement(MarkdownText, {
  text: '```denia-ui\n{"children":[{"kind":"iframe","src":"x"}]}\n```',
  labels,
  features: { svg: true, visualUi: true },
}))
check('未知组件降级为代码块', badUi.includes('md-code-block'), badUi.slice(0, 300))
check('未知组件不渲染界面容器', !badUi.includes('md-ui'), badUi.slice(0, 300))

/* 4) 流式期间不渲染界面/图像:半截内容只会得到空白或闪烁。 */
const streamingUi = await render(React.createElement(MarkdownText, {
  text: UI_FENCE, labels, streaming: true, features: { svg: true, visualUi: true },
}))
check('流式期间不渲染可视化界面', !streamingUi.includes('md-ui'), streamingUi.slice(0, 300))

/* 5) 独立 <svg> 片段(历史消息里常见的裸片段)。 */
const inlineSvg = await render(React.createElement(MarkdownText, {
  text: '图示如下:\n\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="3"/></svg>',
  labels,
  features: { svg: true, visualUi: false },
}))
check('独立 <svg> 片段渲染成图像', inlineSvg.includes('md-svg'), inlineSvg.slice(0, 400))
check('独立 <svg> 的图形内容保留', inlineSvg.includes('circle'), inlineSvg.slice(0, 400))

const inlineSvgOff = await render(React.createElement(MarkdownText, {
  text: '图示如下:\n\n<svg xmlns="http://www.w3.org/2000/svg"><circle cx="4" cy="4" r="3"/></svg>',
  labels,
  features: { svg: false, visualUi: false },
}))
check('开关关闭时独立 <svg> 保持原文', !inlineSvgOff.includes('md-svg'), inlineSvgOff.slice(0, 300))

/* 6) 普通消息不受影响。 */
const plain = await render(React.createElement(MarkdownText, {
  text: '# 标题\n\n正文 **加粗** 与 `代码`。\n\n$E=mc^2$',
  labels,
  features: { svg: true, visualUi: true },
}))
check('普通 Markdown 仍然渲染标题', plain.includes('<h1'), plain.slice(0, 300))
check('公式仍然渲染为 KaTeX', plain.includes('katex'), plain.slice(0, 400))

/* 7) 带脚本的 SVG 不执行也不渲染脚本。 */
const scripted = await render(React.createElement(MarkdownText, {
  text: '```svg\n<svg xmlns="http://www.w3.org/2000/svg"><script>window.__pwned=1</script><rect/></svg>\n```',
  labels,
  features: { svg: true, visualUi: false },
}))
check('SVG 里的 script 不出现在 DOM', !scripted.includes('<script'), scripted.slice(0, 400))
check('SVG 脚本没有执行', dom.window.__pwned === undefined, String(dom.window.__pwned))

/* 8) 交互界面:点击只能经回调把文本交出去,不会自己执行任何东西。 */
const picks = []
const interactive = [
  '```denia-ui',
  JSON.stringify({
    mode: 'interactive',
    children: [
      {
        kind: 'actions',
        items: [{ label: '采纳方案 A', action: { prompt: '按方案 A 实施' } }],
      },
      {
        kind: 'choices',
        options: [{ label: '方案 B', value: '按方案 B 实施' }],
      },
    ],
  }),
  '```',
].join('\n')
const host = document.createElement('div')
document.body.appendChild(host)
const root = createRoot(host)
root.render(React.createElement(MarkdownText, {
  text: interactive,
  labels,
  features: { svg: true, visualUi: true },
  onUiPrompt: (text) => picks.push(`prompt:${text}`),
  onUiChoose: (value) => picks.push(`choice:${value}`),
}))
await new Promise((resolve) => setTimeout(resolve, 30))
const actionButton = [...host.querySelectorAll('button')].find((button) =>
  button.textContent?.includes('采纳方案 A'))
const choiceButton = [...host.querySelectorAll('button')].find((button) =>
  button.textContent?.includes('方案 B'))
check('交互界面的动作按钮存在', actionButton !== undefined, host.innerHTML.slice(0, 500))
check('交互界面的选项按钮存在', choiceButton !== undefined, host.innerHTML.slice(0, 500))
actionButton?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
choiceButton?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
await new Promise((resolve) => setTimeout(resolve, 30))
check('动作把文本交给回调', picks.includes('prompt:按方案 A 实施'), JSON.stringify(picks))
check('选项把值交给回调', picks.includes('choice:按方案 B 实施'), JSON.stringify(picks))
root.unmount()
host.remove()

/* 9) 没有回调时动作按钮禁用:界面在只读场景下不能"看起来能点"。 */
const noHandler = await render(React.createElement(MarkdownText, {
  text: interactive,
  labels,
  features: { svg: true, visualUi: true },
}))
check('无回调时动作按钮禁用', noHandler.includes('disabled'), noHandler.slice(0, 600))

console.log('')
if (failed > 0) {
  console.log(`✗ ${failed} 项失败`)
  process.exit(1)
}
console.log('✓ 全部通过')

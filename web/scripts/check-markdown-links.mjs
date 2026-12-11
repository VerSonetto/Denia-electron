/**
 * Markdown 外链行为回归:mailto 必须真的可用,危险协议必须不出现在 DOM 里。
 *
 * Electron 主窗口不能同窗口导航到 mailto:(Chromium 以 net::ERR_ABORTED 结束),
 * 所以 mailto 与 http(s) 一样渲染成 target="_blank",交给壳的 window-open 处理
 * (主进程 shell.openExternal)。file:/javascript: 等协议仍被协议白名单拒绝,
 * 连 <a href> 都不应产生。
 *
 *   node scripts/check-markdown-links.mjs
 *
 * 用 jsdom 渲染真实 MarkdownText:静态扫源码看不出 target 属性到底落到哪个协议上。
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

// 与 check-rich-render.mjs 相同的 jsdom 垫片:只补 React 渲染需要的那批全局。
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

const bundle = join(outDir, 'markdown-links.mjs')
await build({
  stdin: {
    contents: `export { MarkdownText } from './src/markdown/MarkdownText.tsx'`,
    resolveDir: webRoot,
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
  define: { 'process.env.NODE_ENV': '"development"' },
})

const [{ MarkdownText }, React, { createRoot }] = await Promise.all([
  import(`${new URL(`file://${bundle.replace(/\\/g, '/')}`).href}?t=${Date.now()}`),
  import('react'),
  import('react-dom/client'),
])

const labels = { code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' }

async function render(text) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  root.render(React.createElement(MarkdownText, { text, labels, features: { svg: false, visualUi: false } }))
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

/* 1) mailto:外链走新窗口,不再同窗口导航。 */
const mailto = await render('[邮件](mailto:user@example.com)')
check('mailto 链接渲染为 <a>', mailto.includes('<a '), mailto)
check('mailto 保留目标地址', mailto.includes('href="mailto:user@example.com"'), mailto)
check('mailto 以 target="_blank" 交给壳处理', mailto.includes('target="_blank"'), mailto)
check('mailto 带 noopener noreferrer', /rel="noopener noreferrer"/.test(mailto), mailto)

/* 2) http(s) 保持既有的新窗口行为。 */
const https = await render('[网页](https://example.com/docs?q=1)')
check('https 链接以 target="_blank" 打开', https.includes('href="https://example.com/docs?q=1"') && https.includes('target="_blank"'), https)

/* 3) 危险协议被白名单拒绝:不产生可导航的 <a href>。 */
for (const [label, target] of [
  ['javascript:', 'javascript:alert(1)'],
  ['file:', 'file:///C:/Windows/win.ini'],
  ['data:', 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg=='],
  ['about:', 'about:blank'],
]) {
  const html = await render(`[${label}](<${target}>)`)
  check(`${label} 不渲染为链接`, !/<a\b/i.test(html), html)
  check(`${label} 的链接文字仍作为纯文本保留`, html.includes(label), html)
}

/* 4) 协议大小写不改变判定:MAILTO 仍放行,JaVaScRiPt 仍拒绝。 */
const upperMailto = await render('[邮件](MAILTO:user@example.com)')
check('MAILTO(大写)仍以 target="_blank" 放行', upperMailto.includes('target="_blank"') && /href="MAILTO:user@example\.com"/.test(upperMailto), upperMailto)
const mixedJs = await render('[x](<JaVaScRiPt:alert(1)>)')
check('JaVaScRiPt(混合大小写)仍被拒绝', !/<a\b/i.test(mixedJs), mixedJs)

if (failed) {
  console.log(`\n${failed} FAIL`)
  process.exitCode = 1
} else {
  console.log('\n✓ Markdown 外链行为检查全部通过')
}

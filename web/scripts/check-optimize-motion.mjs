/**
 * 「优化提示词」进行中动效的回归网。
 *
 *   node scripts/check-optimize-motion.mjs
 *
 * 改动前的优化态是 box-shadow 呼吸(`optimize-glow`) + 正文 `text-shadow`,
 * 两者都已删掉。本脚本钉住替换后的契约:
 *   1) 旧的呼吸与文字发光彻底消失(源码里连 @keyframes 都不剩);
 *   2) 新动效存在,且只靠 CSS 可表达的属性(background-position)推进,
 *      不碰布局尺寸,不做 JS 逐帧驱动;
 *   3) 动效层是绝对定位的装饰层,画在正文下方的留白里;正文只退一档次级
 *      前景,不被模糊、不被遮挡;动效宿主不能被 overflow 裁切;
 *   4) prefers-reduced-motion: reduce 有显式规则,关掉动画、收起笔尖,
 *      保留一条静态细线作为状态暗示;
 *   5) 真实的 ComposerEditor 在 optimizing 下仍然可读:只读、保留原文与
 *      占位机制,组件 API 不变(preview 的「优化中」变体走同一组件)。
 *
 * 只抓"能机械判定的部分";笔尖在视觉上是否压字、节奏是否舒服,只能人工
 * 目视 preview 的「优化中」变体。
 */
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

const here = dirname(fileURLToPath(import.meta.url))
const webRoot = join(here, '..')
const src = join(webRoot, 'src')
const css = readFileSync(join(src, 'styles', 'composer.css'), 'utf8')
const responsive = readFileSync(join(src, 'styles', 'responsive.css'), 'utf8')

let failed = 0
const ok = (label) => console.log(`ok   ${label}`)
const fail = (label, detail) => {
  failed++
  console.log(`FAIL ${label}${detail ? `\n     ${detail}` : ''}`)
}

/**
 * 收集某个选择器出现的**所有**规则体。
 *
 * 同一个选择器可能先出现在合并选择器里(共享绝对定位/动画),再单独出现
 * (只写自己那几行),还在 reduced-motion 段里覆盖一次。断言关心的是
 * "这套规则整体表达了什么",所以串起来判断,而不是只抓第一处。
 */
function ruleBodies(selector) {
  const bodies = []
  let from = 0
  while (true) {
    const index = css.indexOf(selector, from)
    if (index < 0) break
    const open = css.indexOf('{', index)
    const close = css.indexOf('}', open)
    if (open < 0 || close < 0) break
    bodies.push(css.slice(open + 1, close))
    from = close + 1
  }
  return bodies.join('\n')
}

/** 截取一个关键帧整块(含内部各档)。 */
function keyframes(name) {
  return new RegExp(`@keyframes\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(css)?.[1] ?? ''
}

/** 某个声明块里声明的属性名集合(用来断言"没有偷偷改布局")。 */
function declaredProperties(body) {
  return new Set(
    [...body.matchAll(/(^|[;{\s])([a-z-]+)\s*:/g)].map((match) => match[2]),
  )
}

/* ---------- 1) 旧动效被删除 ---------- */
{
  const removed = []
  if (/@keyframes\s+optimize-glow/.test(css)) removed.push('@keyframes optimize-glow 仍在')
  if (/animation:\s*optimize-glow/.test(css)) removed.push('optimize-glow 仍在被引用')
  if (/\.prompt-panel\.optimizing\s*\{[^}]*box-shadow/.test(css)) removed.push('优化态仍改卡片阴影')
  if (/\.prompt-panel\.optimizing \.prompt-editor\s*\{[^}]*text-shadow/.test(css)) {
    removed.push('正文仍有 text-shadow 发光')
  }
  if (removed.length === 0) ok('边缘呼吸光(optimize-glow)与正文发光已彻底移除')
  else fail('旧动效仍有残留', removed.join('; '))
}

/* ---------- 2) 新动效:存在、只推进 background-position、不碰布局 ---------- */
{
  const line = ruleBodies('.prompt-panel.optimizing .prompt-bar::before')
  const tip = ruleBodies('.prompt-panel.optimizing .prompt-bar::after')
  const sweep = keyframes('optimize-rewrite-sweep')
  const failures = []
  if (sweep === '') failures.push('缺少 optimize-rewrite-sweep 关键帧')
  if (!/animation:\s*optimize-rewrite-sweep/.test(line)) failures.push('笔迹层没挂上重写动画')
  if (!/background-position/.test(sweep)) failures.push('关键帧没有用 background-position 推进')
  // 关键帧只允许动 background-position:改 width/height/top/left 会触发重排,
  // 改 filter/opacity/box-shadow 会整层重绘 —— 既贵又容易和正文抢清晰度。
  const animated = declaredProperties(sweep)
  for (const forbidden of ['width', 'height', 'top', 'left', 'transform', 'filter', 'opacity', 'box-shadow']) {
    if (animated.has(forbidden)) failures.push(`关键帧改了 ${forbidden},应只推进 background-position`)
  }
  // 装饰层不参与盒流、不接收指针,因此不会把正文挤动或挡住点击。
  for (const [body, name] of [[line, '笔迹层'], [tip, '笔尖层']]) {
    if (!/position:\s*absolute/.test(body)) failures.push(`${name}不是绝对定位,会改变文字布局`)
    if (!/pointer-events:\s*none/.test(body)) failures.push(`${name}应不接收指针事件`)
  }
  // 动效宿主在文字下方的工具条顶边,而不是盖在编辑器上。
  if (!/top:\s*0/.test(line)) failures.push('笔迹层应贴在工具条顶边(正文下方)')
  if (!/top:\s*-9px/.test(tip)) failures.push('笔尖应向上抬进正文下内边距,而不是压在文字行上')
  if (failures.length === 0) ok('新动效存在:重写笔迹 + 笔尖,只推进 background-position,不碰布局')
  else fail('新动效契约不完整', failures.join('; '))
}

/* ---------- 3) 可读性:文字不被遮挡或模糊,宿主不被裁切 ---------- */
{
  const editor = ruleBodies('.prompt-panel.optimizing .prompt-editor')
  const line = ruleBodies('.prompt-panel.optimizing .prompt-bar::before')
  const tip = ruleBodies('.prompt-panel.optimizing .prompt-bar::after')
  const failures = []
  if (!/color:\s*var\(--label-secondary\)/.test(editor)) {
    failures.push('只读态应退到次级前景,而不是更暗的层级')
  }
  if (/text-shadow|filter:\s*blur/.test(editor)) failures.push('不得模糊原文')
  if (/opacity:\s*0\.[0-5]/.test(editor)) failures.push('不得把原文压到看不清')
  if (!/cursor:\s*wait/.test(editor)) failures.push('只读态应有等待光标')
  // 动效层必须是"线"而不是"块":1px 笔迹 + 10px 笔尖,都不覆盖文字行。
  if (!/height:\s*1px/.test(line)) failures.push('笔迹层应是 1px 细线,不是色块')
  if (!/height:\s*10px/.test(tip)) failures.push('笔尖应限制在 10px 内,不进正文行')
  if (!/transparent/.test(line)) failures.push('笔迹两端应透明,避免盖住首尾字符')
  // 宿主必须不被裁切:伪元素抬到正文下内边距时,overflow:hidden 的祖先会
  // 把它整块切掉(这正是不能挂在 .prompt-editor 上的原因)。
  if (!/\.prompt-bar\s*\{[^}]*position:\s*relative/.test(responsive)) {
    failures.push('.prompt-bar 应是定位上下文(position: relative)')
  }
  if (/\.prompt-panel \.prompt-editor\s*\{[^}]*overflow:\s*hidden/.test(responsive) &&
      /\.prompt-panel\.optimizing \.prompt-editor::(before|after)/.test(css)) {
    failures.push('动效挂在 overflow:hidden 的 .prompt-editor 上,笔尖会被裁掉')
  }
  if (failures.length === 0) {
    ok('正文保持可读:仅退一档前景、无模糊;动效层为 1px 线 + 10px 笔尖,宿主不被裁切')
  } else {
    fail('可读性契约被破坏', failures.join('; '))
  }
}

/* ---------- 4) reduced-motion ---------- */
{
  // 只取"包住优化态覆盖"的那个媒体段(文件里还有别的 reduced-motion 段)。
  const segments = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/g)]
    .map((match) => match[1])
    .filter((body) => body.includes('.prompt-panel.optimizing'))
  const block = segments.join('\n')
  const line = /\.prompt-panel\.optimizing \.prompt-bar::before\s*\{([\s\S]*?)\}/.exec(block)?.[1] ?? ''
  const tip = /\.prompt-panel\.optimizing \.prompt-bar::after\s*\{([\s\S]*?)\}/.exec(block)?.[1] ?? ''
  const failures = []
  if (block === '') failures.push('composer.css 里没有覆盖优化态的 reduced-motion 段')
  if (!/animation:\s*none/.test(line)) failures.push('reduced-motion 下笔迹动画未关闭')
  if (!/background-image/.test(line)) failures.push('reduced-motion 下缺少静态替代暗示')
  if (!/display:\s*none/.test(tip)) failures.push('reduced-motion 下笔尖游标未收起')
  if (failures.length === 0) ok('prefers-reduced-motion: reduce 下关闭动画、收起笔尖,保留静态细线')
  else fail('reduced-motion 覆盖不完整', failures.join('; '))
}

/* ---------- 5) 真实组件:optimizing 下仍可读、API 不变 ---------- */
{
  const bundle = join(webRoot, 'node_modules', '.shots', 'optimize-motion.mjs')
  mkdirSync(dirname(bundle), { recursive: true })
  await build({
    stdin: {
      contents: `
        export { ComposerEditor } from './components/ComposerEditor'
        export { setLocale } from './i18n'
      `,
      resolveDir: src,
      sourcefile: 'optimize-motion-entry.tsx',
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
    'window', 'document', 'navigator', 'location', 'HTMLElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'KeyboardEvent', 'MutationObserver', 'getComputedStyle', 'localStorage',
    'requestAnimationFrame', 'cancelAnimationFrame', 'SVGElement',
  ]) {
    try {
      globalThis[key] = g[key]
    } catch {
      /* 只读全局跳过 */
    }
  }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const React = await import('react')
  const { act } = React
  const { createRoot } = await import('react-dom/client')
  const { ComposerEditor, setLocale } = await import(pathToFileURL(bundle).href)
  setLocale('zh')

  const root = createRoot(g.document.getElementById('root'))
  const noop = () => {}
  const editorRef = { current: null }
  const render = (optimizing) => act(async () => root.render(React.createElement(ComposerEditor, {
    promptScrollRef: noop,
    editorRef,
    placeholderText: '给 Denia 发消息',
    inert: false,
    optimizing,
    composerReady: true,
    mentionOpen: false,
    mentionLoading: false,
    mentionItems: [],
    mentionActive: 0,
    composingRef: { current: false },
    onDraftChange: noop,
    syncPromptHeight: noop,
    refreshMenus: noop,
    onCopy: noop,
    onCut: noop,
    onPaste: noop,
    onDragOver: noop,
    onDrop: noop,
    onKeyDown: noop,
    onOpenPicker: noop,
  })))

  try {
    await render(true)
    const editor = g.document.querySelector('.prompt-editor')
    assert.ok(editor, 'optimizing 变体应能渲染出真实的 .prompt-editor')
    const failures = []
    // 只读:contentEditable 关掉,aria 同步 —— 读屏知道"现在不能编辑"。
    if (editor.getAttribute('contenteditable') !== 'false') failures.push('优化中应只读(contenteditable=false)')
    if (editor.getAttribute('aria-readonly') !== 'true') failures.push('优化中应暴露 aria-readonly')
    // 占位提示机制仍在(prompt-scroll 的 data-placeholder 没被新结构挤掉)。
    const scroll = g.document.querySelector('.prompt-scroll')
    if (!scroll || !scroll.hasAttribute('data-placeholder')) failures.push('占位提示载体丢失')
    // 新结构没有引入额外的必须节点:动效全在 CSS 伪元素上,DOM 不变。
    if (g.document.querySelector('.composer-toolbar, .prompt-bar') === null) {
      // 本脚本只单独渲染编辑器,工具栏不在此组件内;改为断言外层面板类可组合。
      const page = readFileSync(join(src, 'pages', 'SessionsPage.tsx'), 'utf8')
      if (!/className=\{`prompt-panel[^`]*optimizing/.test(page)) {
        failures.push('SessionsPage 不再给面板加 optimizing 类(动效不生效)')
      }
    }
    if (failures.length === 0) ok('真实 ComposerEditor:optimizing 下只读、原文与占位机制保留')
    else fail('优化态渲染契约被破坏', failures.join('; '))

    // 结构没变:组件仍只渲染 prompt-scroll / prompt-editor 这一层壳。
    const shells = g.document.querySelectorAll('.prompt-scroll > .prompt-editor').length
    if (shells === 1) ok('新增动效未改变 DOM 结构(纯 CSS 伪元素),组件 API 向后兼容')
    else fail('DOM 结构被额外节点改变', `prompt-scroll > prompt-editor = ${shells}`)

    // 非优化态不受影响:仍可编辑,也不带只读语义。
    await render(false)
    const editable = g.document.querySelector('.prompt-editor')
    const normal = []
    if (editable.getAttribute('contenteditable') !== 'true') normal.push('常态应可编辑')
    if (editable.getAttribute('aria-readonly') === 'true') normal.push('常态不应只读')
    if (normal.length === 0) ok('非优化态不受影响:仍可编辑、无只读语义')
    else fail('常态被优化态样式/属性波及', normal.join('; '))
  } finally {
    await act(async () => root.unmount())
  }
}

/* ---------- 6) 动效宿主与 preview 变体仍在 ---------- */
{
  const toolbar = readFileSync(join(src, 'components', 'ComposerToolbar.tsx'), 'utf8')
  const editorSource = readFileSync(join(src, 'components', 'ComposerEditor.tsx'), 'utf8')
  const page = readFileSync(join(src, 'pages', 'SessionsPage.tsx'), 'utf8')
  const preview = readFileSync(join(src, 'preview.tsx'), 'utf8')
  const failures = []
  // 动效挂在 .prompt-bar::before/after 上,所以工具条必须真的渲染这个节点,
  // 编辑器也必须在,且外层面板带 optimizing 类(选择器链的前两级)。
  if (!/<div className="prompt-bar">/.test(toolbar)) failures.push('ComposerToolbar 不再渲染 .prompt-bar(动效宿主)')
  if (!/className="prompt-editor"/.test(editorSource)) failures.push('ComposerEditor 不再渲染 .prompt-editor')
  if (!/prompt-panel[^`]*optimizing/.test(page)) failures.push('SessionsPage 没有 optimizing 面板类')
  if (!/className=\{`prompt-panel[^`]*optimizing/.test(preview)) failures.push('preview 的 optimizing 变体丢了面板类')
  if (!/id: 'optimizing'/.test(preview)) failures.push('preview 缺少「优化中」变体')
  if (!/<ComposerEditor/.test(page) || !/<ComposerEditor/.test(preview)) {
    failures.push('优化态面板里没有 ComposerEditor')
  }
  if (failures.length === 0) {
    ok('动效宿主仍在:.prompt-bar + optimizing 面板;preview 的「优化中」变体保留')
  } else {
    fail('动效宿主或预览变体缺失', failures.join('; '))
  }
}

console.log(failed === 0 ? '\nALL PASS' : `\n${failed} FAILED`)
// jsdom 定时器会挂住事件循环;先退出再关窗口,避免 close() 的清理异常改写退出码。
process.exit(failed === 0 ? 0 : 1)

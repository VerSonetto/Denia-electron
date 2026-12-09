/**
 * 对话内 SVG 与可视化界面规格的回归网。
 *   node scripts/check-rich-rendering.mjs
 *
 * 这两块都是"模型输出直接变成界面"的入口,失败代价最高的是**不该渲染的
 * 被渲染了**。所以断言分三类:
 *   1) SVG 清洗:脚本、事件属性、外部引用、foreignObject 必须被剔除;
 *   2) SVG 判定:半截/超限/解析失败的输入必须交回文本,而不是渲染空白;
 *   3) 可视化规格:解析通过后受组件白名单约束,越界整体降级。
 *
 * 清洗与解析都是纯函数,不需要 DOM —— 这里用最小的 DOMParser / XMLSerializer
 * 垫片跑在 Node 里,保证脚本不依赖浏览器。
 */
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const webRoot = join(here, '..')
const outDir = join(webRoot, 'node_modules', '.shots')
mkdirSync(outDir, { recursive: true })

async function bundle(entry, name) {
  const outfile = join(outDir, name)
  await build({
    entryPoints: [join(webRoot, 'src', 'markdown', entry)],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    logLevel: 'silent',
  })
  return `${pathToFileURL(outfile).href}?t=${Date.now()}`
}

/* ---- 最小 DOM 垫片:够 DOMParser/XMLSerializer 用,不追求规范完整 ---- */

class FakeNode {
  constructor(doc, name) {
    this.ownerDocument = doc
    this.localName = name
    this.childNodes = []
    this.attributes = []
    this.nodeType = 1
  }
  appendChild(node) {
    node.parentNode = this
    this.childNodes.push(node)
    return node
  }
  setAttribute(name, value) {
    const existing = this.attributes.find((item) => item.name === name)
    if (existing) existing.value = value
    else this.attributes.push({ name, value })
  }
  getAttribute(name) {
    return this.attributes.find((item) => item.name === name)?.value ?? null
  }
  get textContent() {
    return this.childNodes
      .map((child) => (child.nodeType === 3 ? child.value : child.textContent))
      .join('')
  }
}

class FakeText {
  constructor(doc, value) {
    this.ownerDocument = doc
    this.nodeType = 3
    this.value = value
  }
  get textContent() {
    return this.value
  }
}

class FakeDocument {
  createElementNS(_ns, name) {
    return new FakeNode(this, name)
  }
  createTextNode(value) {
    return new FakeText(this, value)
  }
  getElementsByTagName() {
    return []
  }
}

/** 极简 XML 解析:只认元素/文本/自闭合标签,够这些用例。 */
function parseSvg(text) {
  const doc = new FakeDocument()
  const stack = []
  let root = null
  let index = 0
  while (index < text.length) {
    const open = text.indexOf('<', index)
    if (open < 0) break
    if (open > index) {
      const chunk = text.slice(index, open)
      const target = stack[stack.length - 1]
      if (target && chunk.trim() !== '') target.appendChild(doc.createTextNode(chunk))
    }
    const close = text.indexOf('>', open)
    if (close < 0) throw new Error('unterminated tag')
    const raw = text.slice(open + 1, close)
    if (raw.startsWith('?') || raw.startsWith('!')) {
      index = close + 1
      continue
    }
    if (raw.startsWith('/')) {
      stack.pop()
      index = close + 1
      continue
    }
    const selfClosing = raw.endsWith('/')
    const body = selfClosing ? raw.slice(0, -1) : raw
    const space = body.search(/\s/)
    const name = space < 0 ? body : body.slice(0, space)
    const node = doc.createElementNS('http://www.w3.org/2000/svg', name)
    const attrText = space < 0 ? '' : body.slice(space)
    const attrPattern = /([\w:-]+)\s*=\s*"([^"]*)"/g
    let match
    while ((match = attrPattern.exec(attrText)) !== null) {
      node.setAttribute(match[1], match[2])
    }
    const parent = stack[stack.length - 1]
    if (parent) parent.appendChild(node)
    else if (root === null) root = node
    if (!selfClosing) stack.push(node)
    index = close + 1
  }
  if (root === null) throw new Error('no root')
  return { documentElement: root, getElementsByTagName: () => [] }
}

globalThis.DOMParser = class {
  parseFromString(text) {
    const document = new FakeDocument()
    try {
      const parsed = parseSvg(text)
      document.documentElement = parsed.documentElement
      document.documentElement.ownerDocument = document
      rebind(document.documentElement, document)
    } catch {
      document.documentElement = null
    }
    return document
  }
}

function rebind(node, doc) {
  node.ownerDocument = doc
  for (const child of node.childNodes) {
    if (child.nodeType === 3) child.ownerDocument = doc
    else rebind(child, doc)
  }
}

globalThis.XMLSerializer = class {
  serializeToString(node) {
    const attributes = node.attributes
      .map((item) => ` ${item.name}="${item.value}"`)
      .join('')
    const children = node.childNodes.map((child) => this.serializeToString(child)).join('')
    return `<${node.localName}${attributes}>${children}</${node.localName}>`
  }
}

const svgModule = await import(await bundle('svg.ts', 'rich-svg.mjs'))
const specModule = await import(await bundle('uiSpec.ts', 'rich-ui-spec.mjs'))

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

function clean(source) {
  return svgModule.sanitizeSvgMarkup(source)
}

const SAFE = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect x="0" y="0" width="10" height="10" fill="#fff"/></svg>'

/* 1) 该保留的保留。 */
check('普通图形原样保留', clean(SAFE) !== null, true)
check('保留 viewBox 与 fill', /viewBox="0 0 10 10"/.test(clean(SAFE) ?? ''), true)
check('本文档内引用保留', clean('<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"><stop offset="0"/></linearGradient></defs><rect fill="url(#g)"/></svg>') !== null, true)

/* 2) 该剔除的剔除。 */
const scripted = clean('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><rect width="4" height="4"/></svg>')
check('script 元素不出现', /<script/i.test(scripted ?? ''), false)
check('剔除 script 后图形仍渲染', scripted !== null, true)

const handler = clean('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect onclick="alert(2)" width="4" height="4"/></svg>')
check('on* 事件属性不出现', /on\w+=/i.test(handler ?? ''), false)

const foreign = clean('<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>x</div></foreignObject><rect/></svg>')
check('foreignObject 整棵丢弃', /foreign|\<div/i.test(foreign ?? ''), false)

const external = clean('<svg xmlns="http://www.w3.org/2000/svg"><use href="https://evil.example/x.svg#a"/><rect/></svg>')
check('外部 use 引用被剔除', /evil\.example/.test(external ?? ''), false)

const jsUrl = clean('<svg xmlns="http://www.w3.org/2000/svg"><rect fill="url(javascript:alert(1))"/></svg>')
check('javascript: 形式的 fill 被剔除', /javascript/i.test(jsUrl ?? ''), false)

/* 3) 不该当图的交回文本。 */
check('半截 SVG(null)', clean('<svg xmlns="http://www.w3.org/2000/svg"><rect'), null)
check('非 SVG 标签(null)', clean('<div>x</div>'), null)
check('超限返回 null', clean(`<svg xmlns="http://www.w3.org/2000/svg"><!--${'x'.repeat(svgModule.MAX_SVG_CHARS + 10)}--></svg>`), null)
check('空内容返回 null', clean('   '), null)

/* 4) 完整片段定位只认闭合标签。 */
check('完整片段被定位', svgModule.completeSvgAt('前言<svg><rect/></svg>后记', 0)?.start, 2)
check('未闭合片段返回 null', svgModule.completeSvgAt('<svg><rect/>', 0), null)
check('非 svg 前缀不算', svgModule.completeSvgAt('<svgx></svgx>', 0), null)

/* 5) 可视化规格。 */
const staticSpec = specModule.parseUiSpec(JSON.stringify({
  title: '对比',
  mode: 'static',
  children: [
    { kind: 'heading', text: '两个方案', level: 2 },
    { kind: 'table', columns: ['方案', '耗时'], rows: [['A', '1s'], ['B', '2s']] },
    { kind: 'stats', items: [{ label: '总计', value: '3s' }] },
  ],
}))
check('静态规格解析成功', staticSpec?.children.length, 3)
check('模式保持 static', staticSpec?.mode, 'static')

const interactive = specModule.parseUiSpec(JSON.stringify({
  mode: 'interactive',
  children: [{ kind: 'choices', options: [{ label: 'A', value: 'a' }] }],
}))
check('交互规格可判定', interactive !== null && specModule.isInteractiveSpec(interactive), true)

const staticOnly = specModule.parseUiSpec(JSON.stringify({
  mode: 'static',
  children: [{ kind: 'text', text: '纯文本' }],
}))
check('静态规格不被误判为交互', staticOnly !== null && specModule.isInteractiveSpec(staticOnly), false)

check('未知组件整体降级', specModule.parseUiSpec(JSON.stringify({ children: [{ kind: 'iframe', src: 'x' }] })), null)
check('缺字段降级', specModule.parseUiSpec(JSON.stringify({ children: [{ kind: 'table', columns: ['a'] }] })), null)
check('非 JSON 降级', specModule.parseUiSpec('not json'), null)
check('尾随逗号可修复', specModule.parseUiSpec('{"children":[{"kind":"text","text":"ok"},]}') !== null, true)

const scriptAction = specModule.parseUiSpec(JSON.stringify({
  mode: 'interactive',
  children: [{ kind: 'actions', items: [{ label: '危险', action: { prompt: 'x', href: 'javascript:alert(1)' } }] }],
}))
check('非 http(s) 动作链接被丢弃', JSON.stringify(scriptAction).includes('javascript'), false)

const deep = specModule.parseUiSpec(JSON.stringify((() => {
  let node = { kind: 'text', text: 'leaf' }
  for (let depth = 0; depth < specModule.MAX_UI_DEPTH + 2; depth += 1) {
    node = { kind: 'card', children: [node] }
  }
  return { children: [node] }
})()))
check('超深嵌套降级', deep, null)

console.log('')
if (failed > 0) {
  console.log(`✗ ${failed} 项失败`)
  process.exit(1)
}
console.log('✓ 全部通过')

/**
 * 模型输出里的 SVG 只当作「图像」处理:解析、按白名单重建、序列化。
 *
 * 这里不做"过滤危险字符串"式的黑名单清理 —— 黑名单永远漏,而且编辑器里
 * 合法出现的属性一到浏览器就可能被当成脚本入口。做法是反向的:只保留
 * 白名单里的元素与属性,其余整棵子树丢掉。
 *
 * 明确禁止:
 * - `<script>`、`<foreignObject>`(可内嵌 HTML/脚本)、`<style>`(可用 url() 拉远端);
 * - `on*` 事件属性、`href`/`xlink:href` 指向非 `#id` 的目标(外链、data:、javascript:);
 * - 任何含 `javascript:`、`expression(`、`url(` 的属性值。
 *
 * 白名单仍是 SVG 子集,不是完整 SVG 规范:够画常见图表、示意图与图标,
 * 不够的东西会退化成普通文本展示,而不是执行。
 */

/** 单个 SVG 的上限:再长就不当图像渲染,按代码/文本降级,避免卡住渲染线程。 */
export const MAX_SVG_CHARS = 200_000
/** 元素数量上限:防止用几十万个矩形拖死布局。 */
export const MAX_SVG_NODES = 4_000

const ALLOWED_ELEMENTS = new Set([
  'svg',
  'g',
  'defs',
  'title',
  'desc',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'mask',
  'pattern',
  'marker',
  'use',
  'symbol',
])

const ALLOWED_ATTRIBUTES = new Set([
  'xmlns',
  'xmlns:xlink',
  'id',
  'viewBox',
  'preserveAspectRatio',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'd',
  'points',
  'transform',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-miterlimit',
  'opacity',
  'clip-path',
  'clipPathUnits',
  'mask',
  'marker-end',
  'marker-mid',
  'marker-start',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientUnits',
  'gradientTransform',
  'patternUnits',
  'patternTransform',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'letter-spacing',
  'word-spacing',
  'textLength',
  'lengthAdjust',
  'role',
  'aria-label',
  'href',
  'xlink:href',
  'refX',
  'refY',
  'markerWidth',
  'markerHeight',
  'markerUnits',
  'orient',
])

/** 属性值里出现这些片段一律拒绝,不管出现在哪个属性上。 */
const FORBIDDEN_VALUE = /(?:javascript|vbscript|data:text\/html)\s*:|expression\s*\(|<|>/i
/** `url(...)` 只认本文档内的 id(渐变/图案/裁切都在同一份文件里)。 */
const LOCAL_URL = /url\(\s*['"]?\s*#[\w:.-]+\s*['"]?\s*\)/gi

function cleanValue(name: string, value: string): string | null {
  const trimmed = value.trim()
  if (trimmed === '') return ''
  if (FORBIDDEN_VALUE.test(trimmed)) return null
  const withoutLocalUrls = trimmed.replace(LOCAL_URL, '')
  if (/url\s*\(/i.test(withoutLocalUrls)) return null
  // 引用只允许指向文档内的 id;外链、data:、file: 都是"取外部内容"的入口。
  if (name === 'href' || name === 'xlink:href') {
    return trimmed.startsWith('#') ? trimmed : null
  }
  return trimmed
}

function sanitizeElement(element: Element, budget: { left: number }): Element | null {
  budget.left -= 1
  if (budget.left < 0) return null
  const name = element.localName
  if (!ALLOWED_ELEMENTS.has(name)) return null
  const out = element.ownerDocument.createElementNS('http://www.w3.org/2000/svg', name)
  for (const attribute of [...element.attributes]) {
    const attributeName = attribute.name
    if (!ALLOWED_ATTRIBUTES.has(attributeName)) continue
    const value = cleanValue(attributeName, attribute.value)
    if (value === null) continue
    out.setAttribute(attributeName, value)
  }
  for (const child of [...element.childNodes]) {
    if (child.nodeType === 3 /* text */) {
      out.appendChild(element.ownerDocument.createTextNode(child.textContent ?? ''))
      continue
    }
    if (child.nodeType !== 1 /* element */) continue
    const clean = sanitizeElement(child as Element, budget)
    if (clean !== null) out.appendChild(clean)
  }
  return out
}

/**
 * 把一段 SVG 源码清成可安全渲染的标记。
 * @param source - 模型给出的 `<svg>…</svg>` 源码,可带 XML 声明或首尾空白。
 * @returns 清洗后的标记;不是完整 SVG、超限或根节点不是 `<svg>` 时返回 null,
 * 调用方据此降级成普通文本/代码展示。
 */
export function sanitizeSvgMarkup(source: string): string | null {
  const text = source.trim()
  if (text.length === 0 || text.length > MAX_SVG_CHARS) return null
  // 必须是完整的 SVG 文档片段:开始与结束标签都得在,免得把半截内容当图像。
  if (!/^<svg[\s>]/i.test(text) || !/<\/svg\s*>$/i.test(text)) return null
  if (typeof DOMParser === 'undefined') return null
  let parsed: Document
  try {
    parsed = new DOMParser().parseFromString(text, 'image/svg+xml')
  } catch {
    return null
  }
  // XML 解析失败会产出 parsererror 文档;HTML 标签(如 <br>)混进来时也一样。
  if (parsed.getElementsByTagName('parsererror').length > 0) return null
  const root = parsed.documentElement
  if (root === null || root.localName !== 'svg') return null
  const clean = sanitizeElement(root, { left: MAX_SVG_NODES })
  if (clean === null) return null
  if (clean.childNodes.length === 0 && clean.attributes.length <= 1) return null
  return new XMLSerializer().serializeToString(clean)
}

/** 一段文本里 `<svg` 开始到 `</svg>` 结束的完整区域;未闭合时返回 null。 */
export function completeSvgAt(text: string, from: number): { start: number; end: number } | null {
  const start = text.indexOf('<svg', from)
  if (start < 0) return null
  const next = text[start + 4]
  if (next !== undefined && next !== '>' && !/\s/.test(next)) return null
  const close = text.indexOf('</svg>', start)
  if (close < 0) return null
  return { start, end: close + '</svg>'.length }
}

/** 文本节点是否可能包含 SVG(避免每段文字都跑一遍扫描)。 */
export function mayContainSvg(text: string): boolean {
  return text.includes('<svg')
}

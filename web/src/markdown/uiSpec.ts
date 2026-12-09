/**
 * 对话内可视化 UI 的声明式规格。
 *
 * 模型**不能**输出可执行代码:它给的是一份 JSON 描述(卡片/列表/表格/指标/
 * 进度/选择),由前端映射到受控组件。这样「能生成界面」与「不能执行任意
 * 代码」两件事同时成立 —— 渲染器只有这些组件,没有求值、没有 DOM 访问,
 * 交互也只能通过 `action` 字段把结果写回输入框或发出选择。
 *
 * 规格解析是纯函数且刻意严格:任何未知组件、超限、类型不符都整体降级为
 * 原文展示,而不是渲染半截 —— 半截界面比一段代码更让人困惑。
 */

/** 一份规格的字符上限;超过就当普通代码块展示。 */
export const MAX_UI_SPEC_CHARS = 48_000
/** 组件数量上限(含嵌套)。 */
export const MAX_UI_COMPONENTS = 120
/** 嵌套深度上限。 */
export const MAX_UI_DEPTH = 8

export type UiTone = 'neutral' | 'positive' | 'warning' | 'danger'

export interface UiAction {
  /** 点击后写回输入框的文本;与 `href` 二者取一。 */
  prompt?: string
  /** 外链,仅允许 http(s)。 */
  href?: string
  /** 交互控件的提交键(前端据此回传选择)。 */
  value?: string
}

export type UiNode =
  | { kind: 'heading'; text: string; level: 2 | 3 | 4 }
  | { kind: 'text'; text: string; tone?: UiTone }
  | { kind: 'card'; title?: string; tone?: UiTone; children: UiNode[] }
  | { kind: 'list'; ordered?: boolean; items: { text: string; done?: boolean }[] }
  | { kind: 'table'; columns: string[]; rows: string[][] }
  | { kind: 'stats'; items: { label: string; value: string; hint?: string; tone?: UiTone }[] }
  | { kind: 'progress'; label?: string; value: number; max?: number; tone?: UiTone }
  | {
      kind: 'chart'
      chart: 'bar' | 'line'
      title?: string
      series: { label: string; value: number }[]
    }
  | { kind: 'actions'; items: { label: string; action: UiAction; tone?: UiTone }[] }
  | { kind: 'choices'; prompt?: string; options: { label: string; value: string; detail?: string }[] }
  | { kind: 'divider' }

export interface UiSpec {
  title?: string
  /** 展示层提示:静态界面无交互,交互界面至少有一个动作/选择。 */
  mode: 'static' | 'interactive'
  children: UiNode[]
}

const TONES: ReadonlySet<string> = new Set(['neutral', 'positive', 'warning', 'danger'])

function toneOf(value: unknown): UiTone | undefined {
  return typeof value === 'string' && TONES.has(value) ? (value as UiTone) : undefined
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function safeHref(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  try {
    const protocol = new URL(value).protocol
    return protocol === 'http:' || protocol === 'https:' ? value : undefined
  } catch {
    return undefined
  }
}

function actionOf(raw: unknown): UiAction | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const prompt = textOf(record.prompt)?.trim()
  const href = safeHref(record.href)
  const value = textOf(record.value)?.trim()
  const action: UiAction = {
    ...(prompt ? { prompt } : {}),
    ...(href ? { href } : {}),
    ...(value ? { value } : {}),
  }
  return Object.keys(action).length > 0 ? action : null
}

class Budget {
  left = MAX_UI_COMPONENTS
  take(): boolean {
    if (this.left <= 0) return false
    this.left -= 1
    return true
  }
}

/** 解析一个节点;未知类型/超限/字段类型不符返回 null(整份规格随之降级)。 */
function nodeOf(raw: unknown, depth: number, budget: Budget): UiNode | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  if (depth > MAX_UI_DEPTH || !budget.take()) return null
  const record = raw as Record<string, unknown>
  switch (record.kind) {
    case 'heading': {
      const text = textOf(record.text)?.trim()
      if (!text) return null
      const level = record.level === 3 || record.level === 4 ? record.level : 2
      return { kind: 'heading', text, level }
    }
    case 'text': {
      const text = textOf(record.text)
      if (text === null || text.trim() === '') return null
      const tone = toneOf(record.tone)
      return { kind: 'text', text, ...(tone ? { tone } : {}) }
    }
    case 'divider':
      return { kind: 'divider' }
    case 'card': {
      const title = textOf(record.title)?.trim()
      const tone = toneOf(record.tone)
      if (!Array.isArray(record.children)) return null
      const children: UiNode[] = []
      for (const child of record.children) {
        const node = nodeOf(child, depth + 1, budget)
        if (node === null) return null
        children.push(node)
      }
      return {
        kind: 'card',
        ...(title ? { title } : {}),
        ...(tone ? { tone } : {}),
        children,
      }
    }
    case 'list': {
      if (!Array.isArray(record.items)) return null
      const items: { text: string; done?: boolean }[] = []
      for (const entry of record.items) {
        if (typeof entry === 'string') {
          if (entry.trim() === '') return null
          items.push({ text: entry })
          continue
        }
        if (typeof entry !== 'object' || entry === null) return null
        const item = entry as Record<string, unknown>
        const text = textOf(item.text)?.trim()
        if (!text) return null
        items.push({ text, ...(typeof item.done === 'boolean' ? { done: item.done } : {}) })
      }
      return { kind: 'list', ...(record.ordered === true ? { ordered: true } : {}), items }
    }
    case 'table': {
      if (!Array.isArray(record.columns) || !Array.isArray(record.rows)) return null
      const columns = record.columns.map((column) => textOf(column)?.trim() ?? '')
      if (columns.length === 0 || columns.some((column) => column === '')) return null
      const rows: string[][] = []
      for (const row of record.rows) {
        if (!Array.isArray(row) || row.length !== columns.length) return null
        rows.push(row.map((cell) => textOf(cell) ?? ''))
      }
      return { kind: 'table', columns, rows }
    }
    case 'stats': {
      if (!Array.isArray(record.items)) return null
      const items: { label: string; value: string; hint?: string; tone?: UiTone }[] = []
      for (const entry of record.items) {
        if (typeof entry !== 'object' || entry === null) return null
        const item = entry as Record<string, unknown>
        const label = textOf(item.label)?.trim()
        const value = textOf(item.value)?.trim()
        if (!label || value === undefined || value === null || String(value).trim() === '') return null
        const hint = textOf(item.hint)?.trim()
        const tone = toneOf(item.tone)
        items.push({
          label,
          value: String(value),
          ...(hint ? { hint } : {}),
          ...(tone ? { tone } : {}),
        })
      }
      return items.length > 0 ? { kind: 'stats', items } : null
    }
    case 'progress': {
      const value = typeof record.value === 'number' ? record.value : Number.NaN
      const max = typeof record.max === 'number' ? record.max : 100
      if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return null
      const label = textOf(record.label)?.trim()
      const tone = toneOf(record.tone)
      return {
        kind: 'progress',
        value: Math.min(Math.max(0, value), max),
        max,
        ...(label ? { label } : {}),
        ...(tone ? { tone } : {}),
      }
    }
    case 'chart': {
      if (record.chart !== 'bar' && record.chart !== 'line') return null
      if (!Array.isArray(record.series)) return null
      const series: { label: string; value: number }[] = []
      for (const entry of record.series) {
        if (typeof entry !== 'object' || entry === null) return null
        const item = entry as Record<string, unknown>
        const label = textOf(item.label)?.trim()
        const value = typeof item.value === 'number' ? item.value : Number.NaN
        if (!label || !Number.isFinite(value)) return null
        series.push({ label, value })
      }
      if (series.length === 0) return null
      const title = textOf(record.title)?.trim()
      return {
        kind: 'chart',
        chart: record.chart,
        series,
        ...(title ? { title } : {}),
      }
    }
    case 'actions': {
      if (!Array.isArray(record.items)) return null
      const items: { label: string; action: UiAction; tone?: UiTone }[] = []
      for (const entry of record.items) {
        if (typeof entry !== 'object' || entry === null) return null
        const item = entry as Record<string, unknown>
        const label = textOf(item.label)?.trim()
        const action = actionOf(item.action)
        if (!label || action === null) return null
        const tone = toneOf(item.tone)
        items.push({ label, action, ...(tone ? { tone } : {}) })
      }
      return items.length > 0 ? { kind: 'actions', items } : null
    }
    case 'choices': {
      if (!Array.isArray(record.options)) return null
      const options: { label: string; value: string; detail?: string }[] = []
      for (const entry of record.options) {
        if (typeof entry !== 'object' || entry === null) return null
        const option = entry as Record<string, unknown>
        const label = textOf(option.label)?.trim()
        const value = textOf(option.value)?.trim()
        if (!label || !value) return null
        const detail = textOf(option.detail)?.trim()
        options.push({ label, value, ...(detail ? { detail } : {}) })
      }
      if (options.length === 0) return null
      const prompt = textOf(record.prompt)?.trim()
      return { kind: 'choices', options, ...(prompt ? { prompt } : {}) }
    }
    default:
      return null
  }
}

/**
 * 解析一份 `denia-ui` 围栏的正文。
 * @param source - JSON 源码(允许外层 ```json 围栏已被剥离)。
 * @returns 规格;不是合法 JSON、字段类型不符或超出预算时返回 null。
 */
export function parseUiSpec(source: string): UiSpec | null {
  const text = source.trim()
  if (text.length === 0 || text.length > MAX_UI_SPEC_CHARS) return null
  let raw: unknown
  try {
    raw = JSON.parse(text) as unknown
  } catch {
    // 尾随逗号是模型最常见的畸形输出;只在能确定时修一次。
    try {
      raw = JSON.parse(text.replace(/,\s*([}\]])/g, '$1')) as unknown
    } catch {
      return null
    }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const record = raw as Record<string, unknown>
  const budget = new Budget()
  const children: UiNode[] = []
  const list = Array.isArray(record.children) ? record.children : [record]
  for (const child of list) {
    const node = nodeOf(child, 1, budget)
    if (node === null) return null
    children.push(node)
  }
  if (children.length === 0) return null
  const mode = record.mode === 'interactive' ? 'interactive' : 'static'
  const title = textOf(record.title)?.trim()
  return { title, mode, children }
}

/** 递归收集节点里的动作与选择,用来判定"交互界面"是否真有交互。 */
export function isInteractiveSpec(spec: UiSpec): boolean {
  let interactive = false
  const walk = (nodes: readonly UiNode[]): void => {
    for (const node of nodes) {
      if (interactive) return
      if (node.kind === 'actions' || node.kind === 'choices') {
        interactive = true
        return
      }
      if (node.kind === 'card') walk(node.children)
    }
  }
  walk(spec.children)
  return interactive
}

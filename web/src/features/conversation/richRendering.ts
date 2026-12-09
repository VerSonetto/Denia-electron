import { useSyncExternalStore } from 'react'
import type { MarkdownFeatureFlags } from '../../markdown/render'

/**
 * 对话渲染能力开关(console 设置 `richRendering` 的前端镜像)。
 *
 * 三个开关互相独立,但都由同一个设置对象承载:模型画图(SVG)与可视化界面
 * (denia-ui)都属于"把模型输出当界面"的能力,放在一处便于一次性关掉;
 * 关闭后原始内容仍按代码块/文本完整展示,不丢信息。
 *
 * 缺省值刻意保守:SVG 是纯图像、没有交互面,默认开;可视化界面能接受点击,
 * 涉及"模型能让你点什么",默认关,由用户在设置里显式开启。
 */
export interface RichRenderingSettings {
  /** 是否把 ```svg 围栏与独立 `<svg>` 片段渲染成图像。 */
  svg: boolean
  /** 是否渲染模型生成的 ```denia-ui 可视化界面。 */
  visualUi: boolean
}

export const DEFAULT_RICH_RENDERING: RichRenderingSettings = {
  svg: true,
  visualUi: false,
}

let current: RichRenderingSettings = DEFAULT_RICH_RENDERING
const listeners = new Set<() => void>()

/**
 * 宽松解析设置值:缺省键回落默认,已有显式选择不会被改写。
 * @param raw - `console.richRendering` 的原值。
 */
export function normalizeRichRendering(raw: unknown): RichRenderingSettings {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return DEFAULT_RICH_RENDERING
  }
  const record = raw as Record<string, unknown>
  return {
    svg: typeof record.svg === 'boolean' ? record.svg : DEFAULT_RICH_RENDERING.svg,
    visualUi:
      typeof record.visualUi === 'boolean' ? record.visualUi : DEFAULT_RICH_RENDERING.visualUi,
  }
}

/** 写入缓存(App 拉取设置、设置页保存成功后调用)。 */
export function setRichRendering(next: RichRenderingSettings): void {
  if (
    current.svg === next.svg &&
    current.visualUi === next.visualUi
  ) {
    return
  }
  current = next
  for (const listener of listeners) listener()
}

/** 组件渲染路径同步读取当前值。 */
export function peekRichRendering(): RichRenderingSettings {
  return current
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 对话流组件订阅开关;设置变更后立即重渲染。 */
export function useRichRendering(): RichRenderingSettings {
  return useSyncExternalStore(subscribe, peekRichRendering, peekRichRendering)
}

/** 转成 Markdown 渲染器认识的开关形状。 */
export function markdownFeaturesOf(settings: RichRenderingSettings): MarkdownFeatureFlags {
  return { svg: settings.svg, visualUi: settings.visualUi }
}

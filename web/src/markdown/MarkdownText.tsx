/**
 * Untrusted assistant-Markdown renderer over the direct mdast pipeline:
 * `parse.ts` grammars, the incremental streaming parser, and `render.tsx`.
 * While a message streams, all but the trailing two blocks freeze as cached
 * React elements and only the source tail behind them re-parses per chunk,
 * so per-chunk work tracks the tail size instead of the whole reply. Frozen
 * blocks keep their source-offset keys when they cross the freeze boundary,
 * so React reconciles instead of remounting. Known deviation while
 * streaming: a reference-style link or footnote whose definition sits on the
 * other side of the freeze boundary renders literally until the settled
 * full parse self-heals it.
 */

import { memo, useLayoutEffect, useMemo, useRef } from 'react'
import type { ReactNode } from 'react'
import { IncrementalMarkdownParser } from './incremental'
import { parseGfm, parseGfmWithMath } from './parse'
import { HeadingRepair, repairMalformedHeadings } from './repairHeadings'
import {
  collectReferenceTargets, createReferenceTargets, renderBlocks, renderFootnoteSection,
  wrapBlockChildren,
} from './render'
import type {
  MarkdownImageResolver, MarkdownLabels, MarkdownRenderContext, MarkdownFeatureFlags, ReferenceTargets,
} from './render'
import { useParagraphReveal } from './paragraphReveal'
import 'katex/dist/katex.min.css'

export type { MarkdownCodeLabels, MarkdownLabels } from './render'

/** One settled full render: parse with math, resolve references, append the footnote section. */
function renderSettled(
  text: string,
  labels: MarkdownLabels,
  resolveImageUrl?: MarkdownImageResolver,
  features?: MarkdownFeatureFlags,
  onUiPrompt?: (text: string) => void,
  onUiChoose?: (value: string) => void,
): ReactNode[] {
  const root = parseGfmWithMath(text)
  const targets = createReferenceTargets()
  collectReferenceTargets(root.children, targets)
  const context: MarkdownRenderContext = {
    streaming: false,
    labels,
    ...(resolveImageUrl ? { resolveImageUrl } : {}),
    ...(features ? { features } : {}),
    ...(onUiPrompt ? { onUiPrompt } : {}),
    ...(onUiChoose ? { onUiChoose } : {}),
    targets,
    footnoteOrder: [],
    footnoteCounts: new Map(),
  }
  const blocks = wrapBlockChildren(
    renderBlocks(root.children.map((node, index) => ({ node, key: index })), context),
    false,
  )
  const section = renderFootnoteSection(context)
  return section === null ? blocks : [...blocks, '\n', section]
}

/**
 * Streaming render state for one growing message: the incremental parser,
 * the frozen blocks' cached elements, and the reference/footnote state their
 * rendering consumed (footnote numbering assigned to frozen references is
 * final, so the tail continues from a copy of it each frame).
 */
class StreamingRenderer {
  private readonly parser = new IncrementalMarkdownParser(parseGfm)
  private generation = -1
  private frozenCount = 0
  private frozenElements: ReactNode[] = []
  private frozenTargets: ReferenceTargets = createReferenceTargets()
  private frozenFootnoteOrder: string[] = []
  private frozenFootnoteCounts = new Map<string, number>()
  private lastText: string | null = null
  private lastRendered: ReactNode[] = []

  /**
   * @param labels - Localized Markdown chrome baked into cached elements; the
   * owner replaces the renderer when it changes.
   * @param resolveImageUrl - Optional file-preview image resolver; a new
   * identity invalidates the cached stream because it changes image output.
   */
  constructor(
    private readonly labels: MarkdownLabels,
    private readonly resolveImageUrl?: MarkdownImageResolver,
    private readonly features?: MarkdownFeatureFlags,
  ) {}

  /**
   * Streaming 期间固定 `streaming: true` 的上下文:SVG 与可视化界面只在
   * 定稿后渲染,所以这里不需要 UI 回调。
   */
  private contextOf(footnoteOrder: string[], footnoteCounts: Map<string, number>, targets: ReferenceTargets): MarkdownRenderContext {
    return {
      streaming: true,
      labels: this.labels,
      ...(this.resolveImageUrl ? { resolveImageUrl: this.resolveImageUrl } : {}),
      ...(this.features ? { features: this.features } : {}),
      targets,
      footnoteOrder,
      footnoteCounts,
    }
  }

  /**
   * Render the current accumulated text. Idempotent per text value, so React
   * may re-execute the calling render freely.
   * @param text - The full accumulated markdown source.
   * @returns Frozen elements, re-rendered tail, and the footnote section.
   */
  render(text: string): ReactNode[] {
    if (text === this.lastText) return this.lastRendered
    const { frozen, tail, generation } = this.parser.update(text)
    if (generation !== this.generation) {
      this.generation = generation
      this.frozenCount = 0
      this.frozenElements = []
      this.frozenTargets = createReferenceTargets()
      this.frozenFootnoteOrder = []
      this.frozenFootnoteCounts = new Map()
    }
    const newlyFrozen = frozen.slice(this.frozenCount)
    collectReferenceTargets(newlyFrozen.map(block => block.node), this.frozenTargets)
    // Targets visible this frame: everything frozen so far plus the current
    // tail parse — a newly frozen block's references resolved against the
    // same parse tree its definitions came from.
    const frameTargets: ReferenceTargets = {
      definitions: new Map(this.frozenTargets.definitions),
      footnotes: new Map(this.frozenTargets.footnotes),
    }
    collectReferenceTargets(tail.map(block => block.node), frameTargets)
    if (newlyFrozen.length > 0) {
      const frozenContext = this.contextOf(
        this.frozenFootnoteOrder,
        this.frozenFootnoteCounts,
        frameTargets,
      )
      // Separator newlines are cached alongside the elements so the
      // assembled children match the settled pipeline's block wrapping.
      const batch = [...this.frozenElements]
      for (const element of renderBlocks(newlyFrozen, frozenContext)) {
        if (batch.length > 0) batch.push('\n')
        batch.push(element)
      }
      this.frozenElements = batch
      this.frozenCount = frozen.length
    }
    const tailContext = this.contextOf(
      [...this.frozenFootnoteOrder],
      new Map(this.frozenFootnoteCounts),
      frameTargets,
    )
    const children = [...this.frozenElements]
    for (const element of renderBlocks(tail, tailContext)) {
      if (children.length > 0) children.push('\n')
      children.push(element)
    }
    const section = renderFootnoteSection(tailContext)
    if (section !== null) children.push('\n', section)
    this.lastText = text
    this.lastRendered = children
    return this.lastRendered
  }
}

/**
 * Render untrusted assistant-authored Markdown as semantic React elements.
 * @param props - Markdown source text preserved by the session projection;
 * `streaming` reveals completed batches and parses them incrementally;
 * TeX stays literal until the finalized full parse;
 * `labels` forwards localized fence and footnote chrome — pass a
 * reference-stable object (memoized per locale revision), because a new
 * identity discards the streaming render cache mid-message.
 * @returns A GFM document with TeX math rendered through KaTeX; raw HTML,
 * relative links, and unsafe protocols are disabled, while absolute HTTP(S)
 * images render directly. A file-preview caller may pass `resolveImageUrl` to
 * additionally resolve relative/root-relative project images.
 */
export const MarkdownText = memo(function MarkdownText({
  text,
  streaming = false,
  labels,
  resolveImageUrl,
  features,
  onUiPrompt,
  onUiChoose,
}: {
  text: string
  streaming?: boolean
  labels: MarkdownLabels
  /**
   * Optional file-preview resolver for relative/root-relative images.
   * Conversation callers omit it, keeping remote-only image behavior.
   */
  resolveImageUrl?: MarkdownImageResolver
  /** 展示能力开关;缺省全开。 */
  features?: MarkdownFeatureFlags
  /** 可视化界面的动作写回输入框;缺省时按钮禁用。 */
  onUiPrompt?: (text: string) => void
  /** 可视化界面的选项被选中。 */
  onUiChoose?: (value: string) => void
}) {
  const streamRef = useRef<StreamingRenderer | null>(null)
  const repairRef = useRef<HeadingRepair | null>(null)
  const streamLabelsRef = useRef<MarkdownLabels>(labels)
  const streamResolverRef = useRef(resolveImageUrl)
  const containerRef = useRef<HTMLDivElement>(null)
  const animatedBlocks = useRef<WeakSet<HTMLElement>>(new WeakSet())
  const wasStreaming = useRef(streaming)
  const reveal = useParagraphReveal(text, streaming)
  const displayText = reveal.text
  const live = streaming || !reveal.done
  // 能力开关以值参与缓存失效:切换设置后已渲染的消息必须重算,而不是沿用
  // 上一份(可能渲染成代码块的)元素树。
  const featuresKey = `${features?.svg === false ? '0' : '1'}${features?.visualUi === true ? '0' : '1'}`
  const children = useMemo(() => {
    if (!live) {
      streamRef.current = null
      repairRef.current = null
      // 定稿走全量修复:模型漏写的标题分隔空格与黏连的表格在这一遍统一还原。
      return renderSettled(
        repairMalformedHeadings(text),
        labels,
        resolveImageUrl,
        features,
        onUiPrompt,
        onUiChoose,
      )
    }
    if (
      streamRef.current === null ||
      repairRef.current === null ||
      streamLabelsRef.current !== labels ||
      streamResolverRef.current !== resolveImageUrl
    ) {
      streamRef.current = new StreamingRenderer(labels, resolveImageUrl, features)
      repairRef.current = new HeadingRepair()
      streamLabelsRef.current = labels
      streamResolverRef.current = resolveImageUrl
    }
    // 修复后的文本不是原文的逐字前缀(拆分黏连会插入换行),增量解析器会因此
    // 重置冻结前缀。这是刻意取舍:拆分依赖后到的信息,只追加的方案做不到。
    return streamRef.current.render(repairRef.current.repair(displayText))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- features 以 featuresKey 参与
  }, [displayText, live, labels, resolveImageUrl, featuresKey, onUiPrompt, onUiChoose])
  useLayoutEffect(() => {
    const container = containerRef.current
    if (!container) return
    const blocks = Array.from(container.children) as HTMLElement[]
    if (streaming || wasStreaming.current) {
      let order = 0
      blocks.forEach(block => {
        if (animatedBlocks.current.has(block)) return
        animatedBlocks.current.add(block)
        block.style.animationDelay = `${Math.min(order++, 4) * 70}ms`
        block.classList.add('streaming-paragraph-in')
      })
    }
    wasStreaming.current = live
  }, [children, streaming, live])
  return <div className="markdown" ref={containerRef}>{children}</div>
})
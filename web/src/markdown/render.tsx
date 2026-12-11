/**
 * Direct mdast→React markdown renderer. One switch over parsed nodes so
 * streaming can cache frozen blocks as React elements.
 *
 * Untrusted-output policy: link and image destinations pass a protocol
 * allowlist, images additionally require absolute HTTP(S), raw HTML renders
 * as literal text (no HTML enters the DOM), and KaTeX runs without trusted
 * commands. Fragment-anchor URLs fail the allowlist, so footnote references
 * and back-references render as plain text rather than in-page links.
 *
 * Merge-extensible node unions fall through the documented default (render
 * nothing) rather than ending in assertNever: grammars registered elsewhere
 * may add node types this renderer has no mapping for.
 */

import { Fragment, createElement } from 'react'
import type { Key, ReactNode, MouseEvent as ReactMouseEvent, KeyboardEvent as ReactKeyboardEvent } from 'react'
import type * as Md from 'mdast'
import type {} from 'mdast-util-math'
import { normalizeUri } from 'micromark-util-sanitize-uri'
import { CodeBlock } from './CodeBlock'
import { renderTexToReact } from './katex'
import { SvgBlock } from './SvgBlock'
import { UiSpecFence } from './UiSpecView'
import { completeSvgAt, mayContainSvg } from './svg'
import type { PositionedBlock } from './incremental'
import { openProjectFile } from '../fileOpen'

/** Copy-button labels forwarded to fence CodeBlocks (localized by the owner). */
export interface MarkdownCodeLabels {
  /** Copy-button idle label. */
  copyLabel: string
  /** Copy-button label during the post-copy confirmation window. */
  copiedLabel: string
}

/** Resolve one normalized Markdown image destination; return undefined to render alt text. */
export type MarkdownImageResolver = (url: string) => string | undefined

/** Localized chrome for a Markdown document. */
export interface MarkdownLabels {
  code: MarkdownCodeLabels
  footnotes: string
}

function sanitizeUrl(url: string): string {
  try {
    switch (new URL(url).protocol) {
      case 'http:':
      case 'https:':
      case 'mailto:':
        return url
      default:
        return ''
    }
  } catch {
    // Relative and otherwise unparsable destinations are disallowed alongside
    // disallowed protocols.
    return ''
  }
}

function remoteImageUrl(url: string): string | undefined {
  try {
    const protocol = new URL(url).protocol
    return protocol === 'http:' || protocol === 'https:' ? url : undefined
  } catch {
    return undefined
  }
}

/** Link/image reference targets collected from a document (first definition per identifier wins, as in CommonMark). */
export interface ReferenceTargets {
  /** Link/image definitions keyed by upper-cased identifier. */
  definitions: Map<string, Md.Definition>
  /** Footnote definitions keyed by upper-cased identifier. */
  footnotes: Map<string, Md.FootnoteDefinition>
}

/**
 * Create an empty {@link ReferenceTargets}.
 * @returns Fresh empty maps.
 */
export function createReferenceTargets(): ReferenceTargets {
  return { definitions: new Map(), footnotes: new Map() }
}

/**
 * Record every definition and footnote definition under `nodes` into
 * `targets`, depth-first, keeping the first definition per identifier.
 * @param nodes - Subtrees to walk (top-level blocks or any nested children).
 * @param targets - Accumulator, typically shared across incremental segments.
 */
export function collectReferenceTargets(
  nodes: readonly Md.RootContent[],
  targets: ReferenceTargets,
): void {
  for (const node of nodes) {
    if (node.type === 'definition') {
      const id = node.identifier.toUpperCase()
      if (!targets.definitions.has(id)) targets.definitions.set(id, node)
    } else if (node.type === 'footnoteDefinition') {
      const id = node.identifier.toUpperCase()
      if (!targets.footnotes.has(id)) targets.footnotes.set(id, node)
    }
    if ('children' in node) collectReferenceTargets(node.children, targets)
  }
}

/**
 * One render pass's state: immutable options and targets plus the footnote
 * numbering accumulated in document order while references render.
 */
export interface MarkdownRenderContext {
  /** Streaming arm: fences highlight incrementally as they grow; TeX (including ```math fences) stays literal until the settled pass. */
  readonly streaming: boolean
  /** Localized fence copy-button labels. */
  readonly labels: MarkdownLabels
  /** Inside a blockquote's children: tables there always fill the quote's width. */
  readonly inBlockquote?: boolean
  /**
   * Optional owner-supplied image URL resolver. Conversation Markdown leaves
   * this unset (remote HTTP(S) only); the file reader uses it to resolve
   * relative/root-relative project images against the preview route.
   */
  readonly resolveImageUrl?: MarkdownImageResolver
  /** Reference targets visible to this pass. */
  readonly targets: ReferenceTargets
  /** Footnote identifiers in first-reference order; a footnote's number is its 1-based index here. */
  readonly footnoteOrder: string[]
  /** References rendered per identifier; drives the section's back-reference count. */
  readonly footnoteCounts: Map<string, number>
  /**
   * 展示能力开关(设置页控制)。缺省按「全开」处理:不传的调用方(文件读取、
   * 设置预览等)不需要为这些能力再写一遍配置。
   */
  readonly features?: MarkdownFeatureFlags
  /** 可视化界面里的动作要写回输入框时回调;缺省时按钮禁用。 */
  readonly onUiPrompt?: (text: string) => void
  /** 可视化界面里的选项被选中时回调。 */
  readonly onUiChoose?: (value: string) => void
}

/** 消息渲染能力开关。 */
export interface MarkdownFeatureFlags {
  /** 独立 `<svg>` 片段与 ```svg 围栏是否渲染成图像。 */
  svg?: boolean
  /** ```denia-ui 可视化界面是否渲染(关闭后按普通代码块展示)。 */
  visualUi?: boolean
}

/**
 * Render top-level blocks. Nodes that render nothing (definitions, unmapped
 * types) are dropped rather than kept as null placeholders.
 * @param blocks - Blocks with their stream-stable render keys.
 * @param context - The pass state; footnote numbering mutates in document order.
 * @returns One React node per rendered block.
 */
export function renderBlocks(
  blocks: readonly PositionedBlock[],
  context: MarkdownRenderContext,
): ReactNode[] {
  return blocks
    .map(block => renderNode(block.node, block.key, context))
    .filter(element => element !== null)
}

/**
 * Interleave newline text nodes between block-level children. They are
 * invisible between elements but coalesce into adjacent literal raw-HTML text.
 * @param elements - Rendered block children with empty renders already dropped.
 * @param edges - Also emit the leading and trailing newline.
 * @returns The interleaved children.
 */
export function wrapBlockChildren(elements: readonly ReactNode[], edges: boolean): ReactNode[] {
  const wrapped: ReactNode[] = []
  for (const element of elements) {
    if (edges || wrapped.length > 0) wrapped.push('\n')
    wrapped.push(element)
  }
  if (edges && elements.length > 0) wrapped.push('\n')
  return wrapped
}

/**
 * A block child rendered for a parent that must tell paragraphs apart from
 * other blocks (list items unwrap them when tight; footnote bodies receive
 * their back-references inside the trailing paragraph).
 */
type BlockEntry = { paragraph: ReactNode[] } | { element: ReactNode }

/** Render container children into {@link BlockEntry} values, dropping empty renders. */
function renderBlockEntries(
  blocks: readonly Md.RootContent[],
  context: MarkdownRenderContext,
): BlockEntry[] {
  const entries: BlockEntry[] = []
  for (const [index, block] of blocks.entries()) {
    if (block.type === 'paragraph') {
      entries.push({ paragraph: renderChildren(block.children, context) })
    } else {
      const element = renderNode(block, index, context)
      if (element !== null) entries.push({ element })
    }
  }
  return entries
}

function renderChildren(
  nodes: readonly Md.RootContent[],
  context: MarkdownRenderContext,
): ReactNode[] {
  const out: ReactNode[] = []
  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index]!
    // 裸 `<svg>…</svg>` 会被语法拆成多个相邻 `html` 节点(开标签/内容/闭标签),
    // 单看任何一个都不完整。这里把连续的 `html` 片段拼起来再判断;拼出的
    // 整段确实是完整 SVG 才交给渲染器,否则按原节点逐个展示。
    if (node.type === 'html' && context.features?.svg !== false && !context.streaming) {
      let end = index
      let joined = node.value
      while (end + 1 < nodes.length && nodes[end + 1]!.type === 'html') {
        end += 1
        joined += (nodes[end] as Md.Html).value
      }
      if (end > index && joined.trimStart().startsWith('<svg')) {
        const span = completeSvgAt(joined, 0)
        if (span !== null && joined.slice(span.end).trim() === '') {
          out.push(
            <SvgBlock key={`svg-${index}`} source={joined.slice(span.start, span.end)} fallback={joined} />,
          )
          index = end
          continue
        }
      }
    }
    out.push(renderNode(node, index, context))
  }
  return out
}

/**
 * 文本节点里夹带的完整 `<svg>…</svg>` 片段。
 *
 * 模型常把整张图当一个段落吐出来(没有围栏、也不在代码块里),此时
 * CommonMark 会把它当普通文本。这里在文本层切开:完整片段交给 SVG 渲染器,
 * 其余部分保持原样。不完整片段(流式中的半截)原样输出,所以不会出现
 * "图还没到就先空一块"的跳版。
 */
function renderTextNode(value: string, key: Key, context: MarkdownRenderContext): ReactNode {
  if (context.streaming || context.features?.svg === false || !mayContainSvg(value)) {
    return value
  }
  const parts: ReactNode[] = []
  let cursor = 0
  while (cursor < value.length) {
    const span = completeSvgAt(value, cursor)
    if (span === null) break
    if (span.start > cursor) parts.push(value.slice(cursor, span.start))
    const source = value.slice(span.start, span.end)
    parts.push(
      <SvgBlock
        key={`svg-${span.start}`}
        source={source}
        fallback={source}
      />,
    )
    cursor = span.end
  }
  if (parts.length === 0) return value
  if (cursor < value.length) parts.push(value.slice(cursor))
  return <Fragment key={key}>{parts}</Fragment>
}

function renderNode(node: Md.RootContent, key: Key, context: MarkdownRenderContext): ReactNode {
  switch (node.type) {
    case 'text':
      return renderTextNode(node.value, key, context)
    case 'paragraph':
      return <p key={key}>{renderChildren(node.children, context)}</p>
    case 'heading':
      return createElement(`h${node.depth}`, { key }, ...renderChildren(node.children, context))
    case 'blockquote':
      return (
        <blockquote key={key}>
          {wrapBlockChildren(
            renderChildren(node.children, { ...context, inBlockquote: true }).filter(child => child !== null),
            true,
          )}
        </blockquote>
      )
    case 'thematicBreak':
      return <hr key={key} />
    case 'break':
      return <Fragment key={key}><br />{'\n'}</Fragment>
    case 'strong':
      return <strong key={key}>{renderChildren(node.children, context)}</strong>
    case 'emphasis':
      return <em key={key}>{renderChildren(node.children, context)}</em>
    case 'delete':
      return <del key={key}>{renderChildren(node.children, context)}</del>
    case 'inlineCode': {
      // Parity with mdast-util-to-hast: inline code renders line endings as spaces.
      const value = node.value.replace(/\r?\n|\r/g, ' ')
      // An inline-code token that is entirely an absolute HTTP(S) URL keeps
      // its code chrome and gains the same safe external anchor as a link.
      const href = inlineCodeHttpUrl(value)
      if (href !== undefined) return <code key={key}>{renderSafeLink(href, [value], 'link')}</code>
      // File paths are commonly emitted as inline code in tool explanations.
      // Only path-shaped values with a recognized file extension become links;
      // ordinary identifiers such as `config` remain inert code.
      if (looksLikeInlineFileReference(value)) {
        return renderProjectFileLink(value, [<code key="code">{value}</code>], key)
      }
      return <code key={key}>{value}</code>
    }
    case 'html':
      // 没有 HTML 解析器进入渲染管线:原始 HTML 一律按字面文本展示。唯一的
      // 例外是完整的 `<svg>…</svg>` —— 它是图像而不是标记,交给 SVG 渲染器
      // (清洗后才进 DOM);不完整或关闭了开关时仍然是原文。
      return renderTextNode(node.value, key, context)
    case 'code':
      return renderCode(node, key, context)
    case 'math':
      return <Fragment key={key}>{renderTexToReact(node.value, true)}</Fragment>
    case 'inlineMath':
      return <Fragment key={key}>{renderTexToReact(node.value, false)}</Fragment>
    case 'list':
      return renderList(node, key, context)
    case 'listItem':
      // Reachable only in hand-built trees: the grammar emits items inside lists.
      return renderListItem(node, listItemLoose(node), key, context)
    case 'table':
      return renderTable(node, key, context)
    case 'link':
      return renderAnchor(node.url, renderChildren(node.children, context), key)
    case 'linkReference':
      return renderLinkReference(node, key, context)
    case 'image':
      return renderImage(node.url, node.alt ?? '', key, context)
    case 'imageReference':
      return renderImageReference(node, key, context)
    case 'footnoteReference':
      return renderFootnoteReference(node, key, context)
    case 'definition':
    case 'footnoteDefinition':
      // Targets render elsewhere: definitions resolve references in place;
      // footnote bodies render in the trailing section.
      return null
    default:
      // Documented default for the merge-extensible union: node types without
      // a mapping (tableRow/tableCell outside a table, frontmatter, future
      // grammar contributions) render nothing.
      return null
  }
}

function renderCode(node: Md.Code, key: Key, context: MarkdownRenderContext): ReactNode {
  const language = node.lang ?? undefined
  // The grammar id is recovered from the first word of the info string,
  // which truncates at the first non-word character.
  const lang = language === undefined ? undefined : /^[\w-]+/.exec(language)?.[0]
  // ```svg 是"画出来的图",不是要读的代码:整块交给 SVG 渲染器,渲染不了再
  // 退回普通代码块。流式期间不渲染 —— 半截标记只会得到空白或闪烁。
  if (!context.streaming && lang === 'svg' && context.features?.svg !== false) {
    return (
      <SvgBlock
        key={key}
        source={node.value}
        fallback={<CodeBlock code={`${node.value}\n`} lang={lang} streaming={false} copyLabel={context.labels.code.copyLabel} copiedLabel={context.labels.code.copiedLabel} />}
      />
    )
  }
  // ```denia-ui 是模型生成的可视化界面(声明式规格,不是代码)。
  if (!context.streaming && lang === 'denia-ui' && context.features?.visualUi === true) {
    return (
      <UiSpecFence
        key={key}
        source={node.value}
        fallback={
          <CodeBlock
            code={`${node.value}\n`}
            lang={lang}
            streaming={false}
            copyLabel={context.labels.code.copyLabel}
            copiedLabel={context.labels.code.copiedLabel}
          />
        }
        {...(context.onUiPrompt ? { onPrompt: context.onUiPrompt } : {})}
        {...(context.onUiChoose ? { onChoose: context.onUiChoose } : {})}
      />
    )
  }
  if (node.value === '') {
    // Parity: the replaced pipeline kept the stock <pre> for an empty fence.
    return (
      <pre key={key}>
        <code className={language === undefined ? undefined : `language-${language}`} />
      </pre>
    )
  }
  if (!context.streaming && lang === 'math') {
    // ```math fences render as display TeX once settled.
    return <Fragment key={key}>{renderTexToReact(`${node.value}\n`, true)}</Fragment>
  }
  return (
    <CodeBlock
      key={key}
      // The replaced pipeline appended one synthetic newline that CodeBlock's
      // display trim removes; feeding the bare value would make that trim eat
      // a REAL trailing blank line inside the fence instead.
      code={`${node.value}\n`}
      lang={lang}
      // Streaming keys are source offsets, stable while the fence grows, so
      // the CodeBlock instance (and its incremental highlight session)
      // survives every chunk.
      streaming={context.streaming}
      copyLabel={context.labels.code.copyLabel}
      copiedLabel={context.labels.code.copiedLabel}
    />
  )
}

/** A list is loose when it or any of its items is spread; every item then keeps its paragraphs. */
function listLoose(list: Md.List): boolean {
  return (list.spread ?? false) || list.children.some(listItemLoose)
}

function listItemLoose(item: Md.ListItem): boolean {
  return item.spread ?? item.children.length > 1
}

function renderList(node: Md.List, key: Key, context: MarkdownRenderContext): ReactNode {
  const loose = listLoose(node)
  const properties: { start?: number; className?: string } = {}
  if (typeof node.start === 'number' && node.start !== 1) properties.start = node.start
  if (node.children.some(item => typeof item.checked === 'boolean')) {
    properties.className = 'contains-task-list'
  }
  return createElement(
    node.ordered === true ? 'ol' : 'ul',
    { key, ...properties },
    ...node.children.map((item, index) => renderListItem(item, loose, index, context)),
  )
}

function renderListItem(
  item: Md.ListItem,
  loose: boolean,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const entries = renderBlockEntries(item.children, context)
  const task = typeof item.checked === 'boolean'
  if (task) {
    const checkbox = (
      <span
        key="task-checkbox"
        className={`ui-checkbox-mark${item.checked === true ? ' checked' : ''}`}
        aria-hidden="true"
      />
    )
    const head = entries[0]
    if (head !== undefined && 'paragraph' in head) {
      head.paragraph = head.paragraph.length > 0 ? [checkbox, ' ', ...head.paragraph] : [checkbox]
    } else {
      entries.unshift({ paragraph: [checkbox] })
    }
  }
  // Newline placement and tight-paragraph unwrapping mirror
  // mdast-util-to-hast's list-item handler: a newline before every child
  // except a tight leading paragraph, and after a trailing non-paragraph
  // (or any trailing child when loose).
  const parts: ReactNode[] = []
  for (const [index, entry] of entries.entries()) {
    const isParagraph = 'paragraph' in entry
    if (loose || index !== 0 || !isParagraph) parts.push('\n')
    if (!isParagraph) parts.push(entry.element)
    else if (loose) parts.push(<p key={`p-${index}`}>{entry.paragraph}</p>)
    else parts.push(<Fragment key={`p-${index}`}>{entry.paragraph}</Fragment>)
  }
  const tail = entries[entries.length - 1]
  if (tail !== undefined && (loose || !('paragraph' in tail))) parts.push('\n')
  return (
    <li key={key} className={task ? 'task-list-item' : undefined}>
      {parts}
    </li>
  )
}

function renderTable(node: Md.Table, key: Key, context: MarkdownRenderContext): ReactNode {
  const align = node.align ?? null
  const [headRow, ...bodyRows] = node.children
  const columns = align === null ? headRow?.children.length ?? 0 : align.length
  // Four or more columns read as a comparison matrix: the block keeps the
  // table at natural width; narrower tables — and any table inside a
  // blockquote — fill the column and wrap instead.
  const wide = columns >= 4 && context.inBlockquote !== true
  return (
    // Wide tables rest with overflow-x hidden (the hover-revealed bar in the
    // design sheet), which drops Chromium's implicit scroller focusability —
    // the explicit tabindex keeps them keyboard-reachable.
    <div
      key={key}
      className={wide ? 'md-table-scroll md-table-wide' : 'md-table-scroll md-table-fill'}
      tabIndex={wide ? 0 : undefined}
    >
      <table>
        {headRow !== undefined && <thead>{renderTableRow(headRow, 'th', align, 0, context)}</thead>}
        {bodyRows.length > 0 && (
          <tbody>
            {bodyRows.map((row, index) => renderTableRow(row, 'td', align, index + 1, context))}
          </tbody>
        )}
      </table>
    </div>
  )
}

function renderTableRow(
  row: Md.TableRow,
  cellTag: 'th' | 'td',
  align: readonly Md.AlignType[] | null,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  // With column alignment present, every row renders exactly one cell per
  // column, padding or truncating the row.
  const length = align === null ? row.children.length : align.length
  const cells: ReactNode[] = []
  for (let index = 0; index < length; index++) {
    const cell = row.children[index]
    const alignValue = align?.[index]
    cells.push(createElement(
      cellTag,
      { key: index, style: alignValue == null ? undefined : { textAlign: alignValue } },
      ...(cell === undefined ? [] : renderChildren(cell.children, context)),
    ))
  }
  return <tr key={key}>{cells}</tr>
}

/** Anchor over an already-authored href: allowlisted or unwrapped, external links get the safe attributes. */
function renderSafeLink(href: string, children: ReactNode[], key: Key): ReactNode {
  const safeHref = sanitizeUrl(href)
  if (safeHref === '') {
    // 协议白名单挡下来的相对路径：它可能指向项目内的文件。
    //
    // 相对链接被禁用是有意的（它会变成一次同源导航，控制台就此丢失），
    // 但用户明确要求这类路径可点开到「文件读取」标签页 —— 所以这里渲染成
    // span + role=button 而不是 `<a href>`：没有 href 就不存在任何导航可能
    // （包括右键“在新标签页打开”），比“设了 href 再 preventDefault”更彻底。
    if (!looksLikeProjectPath(href)) return <Fragment key={key}>{children}</Fragment>
    const filePath = decodeFileHref(href)
    return renderProjectFileLink(filePath, children, key)
  }
  // External destinations — http(s) pages and mailto: — open outside the
  // console. `target="_blank"` sends them through the shell's window-open
  // handler (the Electron main process calls `shell.openExternal`), instead of
  // a same-window navigation that Chromium aborts for non-HTTP schemes.
  const external = ['http:', 'https:', 'mailto:'].includes(new URL(safeHref).protocol)
  if (external) {
    return (
      <a key={key} href={safeHref} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    )
  }
  return (
    <a key={key} href={safeHref}>
      {children}
    </a>
  )
}

/**
 * 这个 href 看起来像项目内的文件路径吗？
 *
 * 与 [`sanitizeUrl`] 互补：那个负责放行已知安全协议，这个负责在“剩下的一堆
 * 里”认出可当文件路径处理的那些。排除三类：
 * - 锚点（`#foo`）—— 文档内跳转，不是文件；
 * - 协议相对（`//host/x`）—— 实际是跨站资源；
 * - 带冒号的（`javascript:`、`file:`、`C:\…`）—— 这些要么本来就危险，
 *   要么是绝对路径，而文件读取标签页用的是**相对项目根**的坐标。
 */
function looksLikeProjectPath(href: string): boolean {
  const raw = href.trim()
  if (!raw || raw.startsWith('#') || raw.startsWith('//')) return false
  if (raw.includes(':')) return false
  return true
}

/**
 * 把 markdown 链接目标还原成文件路径。
 *
 * 解析器会把反斜杠转义成 `%5C`（`normalizeUri` 的职责：markdown 里 `\` 是
 * 转义字符，所以 Windows 风格的 `crates\src\main.rs` 会被编码），而
 * `useSidePane` 的归一化只认真正的 `\`。不解码的话，同一个文件从
 * Markdown 链接进来会得到 `crates%5Csrc%5Cmain.rs` 这样一个不存在的路径。
 *
 * 解码失败（畸形转义）时原样返回，交给下游去拒绝。
 */
function decodeFileHref(href: string): string {
  const raw = href.trim()
  if (!raw.includes('%')) return raw
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/** Anchor over a parsed markdown destination, which was normalized before the allowlist saw it. */
function renderAnchor(url: string, children: ReactNode[], key: Key): ReactNode {
  return renderSafeLink(normalizeUri(url), children, key)
}

/**
 * The complete inline-code value when it is exactly an absolute HTTP(S) URL
 * (no surrounding whitespace); anything else stays inert code.
 */
function inlineCodeHttpUrl(value: string): string | undefined {
  if (value.trim() !== value) return undefined
  try {
    const protocol = new URL(value).protocol
    return protocol === 'http:' || protocol === 'https:' ? value : undefined
  } catch {
    return undefined
  }
}

function renderImage(
  url: string,
  alt: string,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const normalized = normalizeUri(url)
  const imageSrc =
    context.resolveImageUrl?.(normalized) ?? remoteImageUrl(sanitizeUrl(normalized))
  if (imageSrc === undefined) {
    return <span key={key} className="md-image-alt">{alt}</span>
  }
  return (
    <img
      key={key}
      className="md-image"
      src={imageSrc}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
    />
  )
}

/** The bracketed source text a reference reverts to when its definition is missing. */
function referenceSuffix(node: Md.LinkReference | Md.ImageReference): string {
  if (node.referenceType === 'collapsed') return '][]'
  if (node.referenceType === 'full') return `][${node.label ?? node.identifier}]`
  return ']'
}

function renderLinkReference(
  node: Md.LinkReference,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const definition = context.targets.definitions.get(node.identifier.toUpperCase())
  if (definition === undefined) {
    // Incremental segments and hand-built trees may still present unresolved
    // references: revert to the bracketed source text.
    return <Fragment key={key}>{'['}{renderChildren(node.children, context)}{referenceSuffix(node)}</Fragment>
  }
  return renderAnchor(definition.url, renderChildren(node.children, context), key)
}

function renderImageReference(
  node: Md.ImageReference,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const definition = context.targets.definitions.get(node.identifier.toUpperCase())
  if (definition === undefined) return `![${node.alt ?? ''}${referenceSuffix(node)}`
  return renderImage(definition.url, node.alt ?? '', key, context)
}

function renderFootnoteReference(
  node: Md.FootnoteReference,
  key: Key,
  context: MarkdownRenderContext,
): ReactNode {
  const id = node.identifier.toUpperCase()
  const seen = context.footnoteCounts.get(id)
  if (seen === undefined) context.footnoteOrder.push(id)
  context.footnoteCounts.set(id, (seen ?? 0) + 1)
  // The in-page anchor fails the protocol allowlist, so only the numbered
  // superscript renders.
  return <sup key={key}>{String(context.footnoteOrder.indexOf(id) + 1)}</sup>
}

/**
 * Render the trailing footnote section for every footnote referenced during
 * the pass, in first-reference order, with one plain-text back-reference
 * marker per rendered reference.
 * @param context - The pass state after all blocks rendered.
 * @returns The section, or null when no referenced footnote has a definition.
 */
export function renderFootnoteSection(context: MarkdownRenderContext): ReactNode | null {
  const items: ReactNode[] = []
  for (const id of context.footnoteOrder) {
    const definition = context.targets.footnotes.get(id)
    if (definition === undefined) continue
    const count = context.footnoteCounts.get(id) ?? 0
    const backrefs: ReactNode[] = []
    for (let reference = 1; reference <= count; reference++) {
      if (backrefs.length > 0) backrefs.push(' ')
      backrefs.push('↩')
      if (reference > 1) backrefs.push(<sup key={`re-${reference}`}>{String(reference)}</sup>)
    }
    const entries = renderBlockEntries(definition.children, context)
    const tail = entries[entries.length - 1]
    const body: ReactNode[] = entries.map((entry, index) => (
      'paragraph' in entry
        ? (
          <p key={`p-${index}`}>
            {entry.paragraph}
            {entry === tail && <>{' '}{backrefs}</>}
          </p>
        )
        : entry.element
    ))
    if (tail === undefined || !('paragraph' in tail)) body.push(...backrefs)
    items.push(
      <li key={id} id={`user-content-fn-${normalizeUri(id.toLowerCase())}`}>
        {wrapBlockChildren(body, true)}
      </li>,
    )
  }
  if (items.length === 0) return null
  return (
    <section key="footnotes" data-footnotes className="footnotes">
      <h2 id="footnote-label" className="sr-only">{context.labels.footnotes}</h2>
      <ol>{items}</ol>
    </section>
  )
}

/**
 * Inline code is a file reference only when it looks like a path or a known
 * filename. Requiring a separator or familiar extension avoids turning code
 * identifiers and short option names into clickable controls.
 */
function looksLikeInlineFileReference(value: string): boolean {
  const raw = value.trim()
  if (!raw || raw !== value || raw.startsWith('#') || raw.startsWith('//') || raw.includes(':')) return false
  if (/[\\/]/.test(raw)) return true
  const basename = raw.split(/[\\/]/).pop() ?? ''
  if (basename.startsWith('.') && basename.length > 1 && !basename.includes('..')) return true
  const extension = /\.([a-zA-Z0-9]+)$/.exec(basename)?.[1]?.toLowerCase()
  return extension !== undefined && INLINE_FILE_EXTENSIONS.has(extension)
}

const INLINE_FILE_EXTENSIONS = new Set([
  'c', 'cc', 'cfg', 'conf', 'cpp', 'cs', 'css', 'csv', 'dart', 'diff', 'dockerfile', 'env',
  'go', 'graphql', 'h', 'hpp', 'html', 'ini', 'java', 'js', 'json', 'jsonc', 'jsx', 'kt',
  'kts', 'less', 'lua', 'md', 'mdx', 'mjs', 'mts', 'patch', 'php', 'prisma', 'proto',
  'ps1', 'py', 'rb', 'rs', 'sass', 'scss', 'sh', 'sql', 'svelte', 'swift', 'toml', 'ts',
  'tsx', 'txt', 'vim', 'vue', 'xml', 'yaml', 'yml', 'zsh',
])

function renderProjectFileLink(filePath: string, children: ReactNode[], key: Key): ReactNode {
  return (
    <span
      key={key}
      className="md-file-link"
      role="button"
      tabIndex={0}
      onClick={(event: ReactMouseEvent<HTMLSpanElement>) => {
        event.preventDefault()
        event.stopPropagation()
        openProjectFile(filePath)
      }}
      onKeyDown={(event: ReactKeyboardEvent<HTMLSpanElement>) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        event.stopPropagation()
        openProjectFile(filePath)
      }}
    >
      {children}
    </span>
  )
}

// Manual/automatic compaction: summarize the visible prefix of the log and
// append one replacement event. Never rewrite the two newest turns.

import type { AppConfig } from '../config.ts'
import { findProvider, resolveDefault } from '../config.ts'
import type { ChatMessage, Envelope, ModelSelection, SessionEvent, ToolSchema } from '../core/wire.ts'
import { streamFor } from '../llm/index.ts'
import { lastSelectionOf, type SessionStore } from '../session/store.ts'
import { SUBAGENT_SNAPSHOT_VERSION } from '../subagents/types.ts'
import { deriveSurface, lastTurn, type SurfaceItem } from './history.ts'
import { lastRequestHeader } from './prefix.ts'

const KEEP_TURNS = 2
const MIN_MESSAGES = 4
const MAX_TRANSCRIPT_CHARS = 60_000
const MAX_ENTRY_CHARS = 2_000
const TIMEOUT_MS = 120_000
const SUMMARY_INSTRUCTION = `你是编码会话的上下文压缩器。把以上历史压缩成结构化摘要,供后续模型无缝继续工作。严格按下面九节输出,保留相同编号与标题:
1. 主要请求与意图
2. 关键技术概念
3. 文件与代码段(保留关键代码片段和 file:line)
4. 错误与修复(包含用户反馈)
5. 问题解决
6. 所有用户消息(逐条列出所有非工具结果的用户消息原文;安全相关指令或约束逐字保留)
7. 待办任务
8. 当前工作
9. 可选下一步(逐字引用最近对话,说明停在哪里)

只写事实,不编造、不评价、不写客套话;不确定的内容标注"未确认"。信息不足的小节写"无"或"未涉及"。只输出纯文本摘要,不要调用任何工具。`
const SYSTEM_PROMPT = SUMMARY_INSTRUCTION

export interface CompactOptions {
  store: SessionStore
  config: AppConfig
  sessionId: string
  selection?: ModelSelection
  /** Abort the summary request when the surrounding turn is cancelled. */
  signal?: AbortSignal
  onFailed?: (message: string) => void
  onUpdated?: () => void
}

/** What one compaction pass did; callers use it for retry and messaging. */
export type CompactOutcome = 'compacted' | 'nothing-to-compact' | 'failed'

// The manual route returns 202 before the request settles. Two clicks must
// not start competing summaries (possibly finishing in reverse order).
const pendingByStore = new WeakMap<SessionStore, Set<string>>()

export async function compactSession(options: CompactOptions): Promise<CompactOutcome> {
  let pending = pendingByStore.get(options.store)
  if (!pending) {
    pending = new Set()
    pendingByStore.set(options.store, pending)
  }
  if (pending.has(options.sessionId)) return 'nothing-to-compact'
  pending.add(options.sessionId)
  try {
    return await compactWindow(options)
  } finally {
    pending.delete(options.sessionId)
  }
}

async function compactWindow(options: CompactOptions): Promise<CompactOutcome> {
  const session = options.store.read(options.sessionId)
  if (!session) return 'nothing-to-compact'
  const child = session.header.subagent
  if (child && !(child.snapshotVersion >= SUBAGENT_SNAPSHOT_VERSION)) {
    // The legacy driver's frozen projection is not this mixed session log.
    options.onFailed?.('旧版子代理使用冻结的历史投影，不能从原始会话日志压缩')
    return 'failed'
  }
  const keepFrom = keepWindowStart(session.events)
  if (keepFrom === null) {
    options.onFailed?.('当前会话没有足够的可压缩历史')
    return 'nothing-to-compact'
  }
  // Derive BEFORE slicing: a rewrite or baseline update after the cut can
  // change the content at an earlier seq. The synthetic previous summary
  // lives at its keep_from - 1 and is part of this prefix too.
  const prefix = deriveSurface(session.events).filter((item) => item.seq < keepFrom)
  const previous = session.events.findLast((event) => event.type === 'compaction-summary')
  if (previous && !prefix.some((item) => item.seq >= previous.keep_from)) {
    options.onFailed?.('此窗口已压缩，没有新的可见历史')
    return 'nothing-to-compact'
  }
  // Retain the original minimum-work gate for a first pass. An existing
  // summary already represents that work; advancing the cut can fold even
  // one new short turn into it.
  if (prefix.length === 0 || (!previous && prefix.length < MIN_MESSAGES)) {
    options.onFailed?.('当前会话没有足够的可压缩历史')
    return 'nothing-to-compact'
  }
  // Cover the entire old range, including folded baselines which must not reappear.
  const replacesFrom = session.events[0]!.seq
  const replacesTo = keepFrom - 1
  // Reuse the main request's prefix when it is available: the summary call
  // then reads the provider cache instead of re-billing the whole history.
  const header = lastRequestHeader(session.events)
  const selection = options.selection ?? lastSelectionOf(session.events) ?? resolveDefault(options.config)
  const provider = findProvider(options.config, selection.provider)
  if (!provider) {
    options.onFailed?.(`选定提供商 ${selection.provider} 不可用，未发送会话历史`)
    return 'failed'
  }
  const frozenSystem = header?.header.system
  const headerTools: ToolSchema[] = header?.header.tools ?? []
  const cachedSystem = typeof frozenSystem === 'string' && frozenSystem !== '' ? frozenSystem : null
  const window =
    provider.models.find((entry) => entry.id === selection.model)?.contextWindow ??
    provider.defaultContextWindow
  const candidates = cachedSystem !== null ? buildCachedSummaryMessages(prefix) : null
  // Reusing the prefix is only free when it still fits: the old transcript
  // path capped its input, and a summary request that overflows the window
  // would fail where it used to succeed.
  const cached =
    candidates !== null &&
    candidates.length > 1 &&
    window !== undefined &&
    window > 0 &&
    estimatePromptTokens(candidates, cachedSystem!, headerTools) <= Math.floor(window * 0.75)
      ? candidates
      : null
  const messages: ChatMessage[] =
    cached ?? [{ role: 'user', content: renderTranscript(prefix, session.events) }]
  const system = cached ? cachedSystem! : SYSTEM_PROMPT
  const tools: ToolSchema[] = cached ? headerTools : []
  const transcript = messages.map((message) => message.content).join('\n\n')
  if (options.signal?.aborted) return 'nothing-to-compact'
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  options.signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  timer.unref?.()
  try {
    const parts: string[] = []
    let finish: string | undefined
    for await (const chunk of streamFor({
      provider,
      model: selection.model,
      system,
      messages,
      tools,
      ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
      cacheKey: options.sessionId,
      signal: controller.signal,
    })) {
      if (chunk.type === 'text-delta') parts.push(chunk.text)
      if (chunk.type === 'finish') finish = chunk.reason.kind
      if (chunk.type === 'block-end' && chunk.block.type === 'tool-call') {
        if (options.signal?.aborted) return 'nothing-to-compact'
        options.onFailed?.('摘要请求返回了工具调用，保留原始历史')
        return 'failed'
      }
    }
    if (options.signal?.aborted) return 'nothing-to-compact'
    if (controller.signal.aborted || finish !== 'stop') {
      options.onFailed?.(`摘要未正常完成（${finish ?? '流中断'}），保留原始历史`)
      return 'failed'
    }
    const summary = parts.join('').trim()
    if (summary === '') {
      options.onFailed?.('压缩摘要为空')
      return 'failed'
    }
    const preTokens = estimateTokens(transcript)
    const postTokens = estimateTokens(summary)
    const turn = lastTurn(session.events)
    options.store.append(options.sessionId, {
      type: 'compaction-summary',
      turn,
      step: 0,
      summary,
      replaces_from: replacesFrom,
      replaces_to: replacesTo,
      keep_from: keepFrom,
      pre_tokens: preTokens,
      post_tokens: postTokens,
    } satisfies SessionEvent)
    options.store.flush(options.sessionId)
    options.onUpdated?.()
    return 'compacted'
  } catch (error) {
    // The surrounding turn's cancellation is not a compaction failure.
    if (options.signal?.aborted) return 'nothing-to-compact'
    options.onFailed?.(
      controller.signal.aborted
        ? '压缩超时'
        : error instanceof Error
          ? error.message
          : String(error),
    )
    return 'failed'
  } finally {
    options.signal?.removeEventListener('abort', abort)
    clearTimeout(timer)
  }
}

/**
 * Count real turns, not user-role rows: deliveries, skill injections and
 * steering can all occur within a turn. The prompt precedes turn-start in
 * current logs; a wake/continuation need not have a prompt at all. The open
 * turn counts in the two-turn window.
 */
function keepWindowStart(events: readonly Envelope[]): number | null {
  const starts: number[] = []
  let prelude: number | null = null
  let open = false
  for (const event of events) {
    switch (event.type) {
      case 'turn-start':
        starts.push(prelude ?? event.seq)
        prelude = null
        open = true
        break
      case 'turn-end':
        // Older fragments can retain an end and input but no start.
        if (!open && prelude !== null) starts.push(prelude)
        prelude = null
        open = false
        break
      case 'user-message':
      case 'agent-delivery':
        if (!open) prelude ??= event.seq
        break
    }
  }
  return starts.length > KEEP_TURNS ? starts[starts.length - KEEP_TURNS]! : null
}

function estimatePromptTokens(
  messages: ChatMessage[],
  system: string,
  tools: ToolSchema[],
): number {
  let chars = system.length + JSON.stringify(tools).length
  for (const message of messages) {
    chars += message.content.length + (message.reasoningContent?.length ?? 0)
    for (const call of message.toolCalls ?? []) chars += call.arguments.length
  }
  return Math.ceil(chars / 4)
}

function textWithImageCount(message: ChatMessage): string {
  const count = message.images?.length ?? 0
  if (count === 0) return message.content
  return `${message.content}${message.content === '' ? '' : '\n'}[图片 ${count} 张]`
}

// Budget in JS string units so astral text cannot overflow the request. Move
// cut points inward if they bisect a surrogate pair; never copy a whole huge
// result into a code-point array just to take two small slices.
function excerpt(text: string): string {
  if (text.length <= MAX_ENTRY_CHARS) return text
  const marker = '\n…（本条消息中段已省略）…\n'
  const room = MAX_ENTRY_CHARS - marker.length
  let head = Math.ceil(room / 2)
  let tail = text.length - Math.floor(room / 2)
  if (text.charCodeAt(head - 1) >= 0xd800 && text.charCodeAt(head - 1) <= 0xdbff) head--
  if (text.charCodeAt(tail) >= 0xdc00 && text.charCodeAt(tail) <= 0xdfff) tail++
  return text.slice(0, head) + marker + text.slice(tail)
}

interface TranscriptEntry {
  block: string
  input: boolean
  summary: boolean
}

function transcriptEntries(prefix: readonly SurfaceItem[], events: readonly Envelope[]): TranscriptEntry[] {
  // Provenance only. In particular, neither the raw event bodies nor older
  // compaction-summary texts are an alternate source of evidence.
  const summaryAt = new Set<number>()
  const userLabels = new Map<number, string>()
  for (const event of events) {
    if (event.type === 'compaction-summary') summaryAt.add(event.keep_from - 1)
    if (event.type === 'user-message') userLabels.set(event.seq, event.injected ? '注入' : '用户')
    if (event.type === 'agent-delivery') userLabels.set(event.seq, '代理投递')
    if (event.type === 'args-cleared') userLabels.set(event.seq, '工具归档说明')
  }
  return prefix.map(({ seq, message, channel, isError }) => {
    let text = textWithImageCount(message)
    const summary = message.role === 'user' && summaryAt.has(seq)
    let label: string
    if (message.role === 'user') {
      label = summary ? '前次摘要' : userLabels.get(seq) ?? '用户角色消息'
    } else if (message.role === 'tool') {
      label = isError ? '工具结果（错误）' : '工具结果'
    } else {
      label = message.role === 'system' ? '系统' : '助手'
      const calls = (message.toolCalls ?? []).map((call) => `[调用 ${call.name} ${call.arguments}]`)
      text = [text, ...calls].filter(Boolean).join('\n')
      if (!text && (message.reasoningContent || message.reasoningReplay?.length)) text = '[推理段未摘录]'
    }
    return {
      block: `[${seq}] ${label}:\n${excerpt(text)}`,
      input: label === '用户' || label === '代理投递' || channel === 'goal' || channel === 'goal-continuation',
      summary,
    }
  })
}

function renderTranscript(prefix: readonly SurfaceItem[], events: readonly Envelope[]): string {
  const entries = transcriptEntries(prefix, events)
  const separator = '\n\n'
  const gap = (count: number): string => `…（此处省略 ${count} 条可见消息）…`
  const fullSize = entries.reduce((size, entry) => size + separator.length + entry.block.length, -separator.length)
  if (fullSize <= MAX_TRANSCRIPT_CHARS) return entries.map((entry) => entry.block).join(separator)

  // Reserve the carried summary and opening/latest input, then a contiguous
  // suffix next to the kept window (last checks, errors, outstanding work).
  // With at most three isolated anchors and that suffix there are at most
  // four gaps. Charge their largest possible markers, and every separator.
  const selected = new Set<number>()
  let remaining = MAX_TRANSCRIPT_CHARS - 4 * (gap(entries.length).length + separator.length)
  const take = (index: number): boolean => {
    if (index < 0 || selected.has(index)) return true
    const cost = separator.length + entries[index]!.block.length
    if (remaining < cost) return false
    remaining -= cost
    selected.add(index)
    return true
  }
  take(entries.findIndex((entry) => entry.summary))
  take(entries.findIndex((entry) => entry.input))
  take(entries.findLastIndex((entry) => entry.input))
  for (let index = entries.length - 1; index >= 0; index--) {
    if (!take(index)) break
  }

  const blocks: string[] = []
  let omitted = 0
  for (let index = 0; index < entries.length; index++) {
    if (!selected.has(index)) {
      omitted++
      continue
    }
    if (omitted) blocks.push(gap(omitted))
    omitted = 0
    blocks.push(entries[index]!.block)
  }
  if (omitted) blocks.push(gap(omitted))
  return blocks.join(separator)
}

/** The unchanged cached prefix plus a per-call summary instruction. */
function buildCachedSummaryMessages(prefix: readonly SurfaceItem[]): ChatMessage[] {
  const messages: ChatMessage[] = []
  for (const item of prefix) {
    const message: ChatMessage = {
      ...item.message,
      cache: { conversationalUser: item.message.role === 'user' && item.channel === null },
    }
    if (message.images && message.images.length > 0) {
      message.content = textWithImageCount(message)
      delete message.images
    }
    messages.push(message)
  }
  // Per-call tail: the next real turn will not contain this instruction, so a
  // breakpoint after it could never be reused.
  messages.push({
    role: 'user',
    content: SUMMARY_INSTRUCTION,
    cache: { perCall: true },
  })
  return messages
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

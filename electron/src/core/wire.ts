// Wire types shared with the existing web UI.
//
// These mirror `web/src/generated/core.ts`. That file is a frozen snapshot of
// the old Rust serde bindings; there is no generator left, so the two must be
// kept in sync by hand. Field names and shapes are part of the HTTP contract:
// the UI folds session events directly, so they must not drift.

import type { SubagentDescriptor } from '../subagents/types.ts'

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool'

/** Compaction methods Denia can select. `shake` is an inline cleanup pass. */
export type CompactionMethodName = 'remote' | 'snapcompact' | 'handoff' | 'shake' | 'soft'

export interface ToolCallRef {
  id: string
  name: string
  arguments: string
}

export interface ImageData {
  mime: string
  data: string
  path?: string
}

/** One ordered wire content block. `parts` supersedes `content` + `images`. */
export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'image'; image: ImageData }

export interface ChatMessage {
  role: ChatRole
  content: string
  images?: ImageData[]
  /**
   * Ordered mixed content (text/image). Compaction archives need text before
   * and after their imaged middle, which `content` + `images` cannot express.
   */
  parts?: MessagePart[]
  reasoningContent?: string
  reasoningReplay?: Array<{ protocol: string; payload: unknown }>
  toolCalls?: ToolCallRef[]
  toolCallId?: string
  /** Compaction archive frames: protected from the per-request media budget. */
  archive?: boolean
  /** Prompt-cache provenance; runtime-only, never persisted. */
  cache?: MessageCache
}

/**
 * How one wire message relates to the provider's prompt cache. `perCall`
 * marks content rebuilt for every request (a prefix that spans it cannot
 * match); `conversationalUser` marks a real user turn, which is the only
 * thing the historical checkpoint decimation counts.
 */
export interface MessageCache {
  perCall?: boolean
  conversationalUser?: boolean
}

export type BlockType = 'text' | 'reasoning' | 'tool-call'

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string; replay?: { protocol: string; payload: unknown } }
  | {
      type: 'tool-call'
      id: string
      name: string
      arguments: string
      incomplete?: boolean
      /** Provider-native call item that must be replayed verbatim (signatures). */
      replay?: { protocol: string; payload: unknown }
    }

export interface TokenUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens?: number
  reasoningTokens?: number
}

export interface LlmFailure {
  message: string
  code: string
  status?: number
  providerRetryAfterMs?: number
  requestId?: string
}

export type FinishReason =
  | { kind: 'stop' }
  | { kind: 'tool-calls' }
  | { kind: 'max-tokens' }
  | { kind: 'aborted'; failure: LlmFailure }
  | { kind: 'error'; failure: LlmFailure }

export type StreamChunk =
  | { type: 'block-start'; index: number; block_type: BlockType }
  | { type: 'text-delta'; index: number; text: string }
  | { type: 'reasoning-delta'; index: number; text: string }
  | { type: 'tool-call-delta'; index: number; id: string; name?: string; arguments_delta: string }
  | { type: 'block-end'; index: number; block: ContentBlock }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'finish'; reason: FinishReason }

export type TurnEndReason =
  | { kind: 'completed' }
  | { kind: 'aborted'; cause?: AbortCause }
  | { kind: 'max-tokens' }
  | { kind: 'error'; failure: LlmFailure }
  | { kind: 'loop-detected'; repeats: number }
  | { kind: 'interrupted' }

export type AbortCause =
  | { kind: 'user' }
  | { kind: 'parent' }
  | { kind: 'hook'; reason: string }
  | { kind: 'disposed' }
  | { kind: 'legacy' }

export type PermissionMode = 'read-only' | 'auto-edit' | 'plan' | 'full'

/** How a pending approval was settled (mirrors the Rust `ApprovalOutcome`). */
export type ApprovalOutcome =
  | 'allowed-once'
  | 'allowed-session'
  | 'rejected'
  | 'cancelled'
  | 'unavailable'

/**
 * The bridge's answer to one approval request. Ordinary approvals only carry
 * `outcome`; a plan approval (`exit_plan`) may also switch the execute mode,
 * the model, and hand back user feedback.
 */
export interface PlanReviewDecision {
  outcome: ApprovalOutcome
  /** Execute mode chosen on approval (only `auto-edit` / `full`). */
  executeMode?: 'auto-edit' | 'full'
  selection?: ModelSelection
  feedback?: string
}

export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface ToolSchema {
  name: string
  description: string
  parameters: unknown
}

/** One choice offered for an `ask` question. `label` is also the answer value. */
export interface AskOption {
  label: string
  description?: string
  /** Structured recommendation flag; the UI highlights it. */
  recommended?: boolean
}

/** One `ask` question: single-select by default, `multiSelect` opts into many. */
export interface AskQuestion {
  /** Caller-supplied stable id, echoed back on the answer. */
  id: string
  question: string
  /** Short eyebrow above the question (e.g. "确认"). */
  header?: string
  /** Optional elaboration rendered between the question and its options. */
  detail?: string
  /** Choices; empty means the answer is free text only. */
  options?: AskOption[]
  multiSelect?: boolean
  /** The custom-answer option is always rendered; this records the caller's wish. */
  allowCustom: boolean
}

export interface AskAnswer {
  id: string
  /** Selected labels; empty when the user typed a custom answer in single-select. */
  selected: string[]
  custom?: string
  /** The user explicitly skipped this question (distinct from an empty answer). */
  skipped?: boolean
}

export type AskOutcome = 'answered' | 'timed-out' | 'cancelled' | 'unavailable'

export interface AskResolution {
  outcome: AskOutcome
  /** Whatever arrived before the deadline; kept on timeout and cancel too. */
  answers?: AskAnswer[]
  /** Why the channel could not ask (`unavailable` only). */
  reason?: string
}

export interface ModelSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

export interface RequestHeaderSnapshot {
  config: {
    provider: string
    model: string
    reasoningEffort?: string
    temperature?: number
    maxTokens?: number
    stop?: string[]
  }
  system?: string
  tools?: ToolSchema[]
}

export interface QuotedContext {
  title: string
  text: string
}

/** Session events the TypeScript host emits (subset of the Rust union). */
export type SessionEvent =
  | { type: 'agent-inbox'; id: string; text: string; source: string }
  | { type: 'agent-delivery'; id: string; text: string; source: string }
  | { type: 'turn-start'; turn: number }
  | { type: 'turn-end'; turn: number; reason: TurnEndReason }
  | { type: 'step-start'; turn: number; step: number }
  | { type: 'step-end'; turn: number; step: number }
  | {
      type: 'user-message'
      text: string
      injected: boolean
      channel?: string
      images?: ImageData[]
      /** Explicitly attached reference snapshots; never part of the display text. */
      quoted?: QuotedContext[]
    }
  | { type: 'system-prompt'; turn: number; step: number; text: string }
  | { type: 'assistant-chunk'; turn: number; step: number; chunk: StreamChunk }
  | {
      type: 'assistant-message'
      turn: number
      step: number
      blocks: ContentBlock[]
      usage?: TokenUsage
      interrupted?: boolean
      source_event_seqs?: number[]
      first_token_time?: number
    }
  | { type: 'tool-call'; turn: number; step: number; call_id: string; name: string; arguments: string }
  | {
      type: 'tool-result'
      turn: number
      step: number
      call_id: string
      content: string
      is_error: boolean
      error?: string
      error_identity?: { name: string; code: string }
      meta?: unknown
      truncation?: { total_chars: number; shown_chars: number }
      /** This result replaces the surface of an older event with that seq. */
      replaces?: number
    }
  | { type: 'args-cleared'; turn: number; step: number; call_id: string; placeholder: string }
  | { type: 'tool-output-chunk'; call_id: string; stream: string; text: string }
  | { type: 'todo-write'; todos: TodoItem[] }
  | { type: 'permission-mode'; mode: PermissionMode }
  | {
      type: 'permission-selection'
      sandbox: 'read-only' | 'project-write' | 'danger-full-access'
      approval: 'untrusted' | 'on-request' | 'never' | { granular: unknown }
      reviewer: 'user' | 'auto-review'
      collaboration: 'default' | 'plan'
    }
  | {
      type: 'approval-asked'
      request_id: string
      call_id: string
      tool: string
      args_preview: string
      reason?: string
    }
  | { type: 'approval-decided'; request_id: string; outcome: ApprovalOutcome }
  | {
      type: 'auto-review'
      request_id: string
      call_id: string
      tool: string
      outcome: 'allow' | 'deny'
      risk_level: string
      user_authorization: string
      rationale: string
    }
  | { type: 'session-title'; title: string }
  | {
      type: 'compaction-summary'
      turn: number
      step: number
      summary: string
      replaces_from: number
      replaces_to: number
      keep_from: number
      pre_tokens?: number
      post_tokens?: number
      /** Harness method that produced this record (display + replay policy). */
      method?: CompactionMethodName
      /** Short display summary; never a replacement for `summary`. */
      short_summary?: string
      /** Versioned auxiliary payload (archive frames / native replay state). */
      payload_id?: string
      /** Cumulative read/modified files at the cut. */
      details?: unknown
      /** Record-format version; absent means the legacy text-summary shape. */
      version?: number
    }
  | { type: 'agent-preset'; preset: string }
  | {
      type: 'ask-requested'
      request_id: string
      /** The tool call that asked; the UI hangs the card on that row. */
      call_id: string
      questions: AskQuestion[]
      /** Waiting budget; the deadline settles the ask as `timed-out`. */
      timeout_ms: number
    }
  | { type: 'ask-resolved'; request_id: string; resolution: AskResolution }
  | {
      type: 'goal'
      op: string
      status: 'active' | 'paused' | 'budget-limited' | 'complete'
      targetId: string
    }
  | { type: 'session-rewound' }
  | { type: 'command-run'; name: string; text: string }
  | { type: 'request-context'; turn: number; step: number; provider: string; model: string; context_window?: number }
  | {
      type: 'request-header'
      turn: number
      step: number
      header: RequestHeaderSnapshot
      reason: 'initial' | 'resume' | 'change' | 'series'
      starts_series?: boolean
    }
  | {
      /**
       * One transient provider failure was absorbed by the retry policy.
       *
       * `attempt` is the retry ordinal (1 = the first retry after the initial
       * request); `delay_ms` is the wait before that retry starts. The event is
       * persistent so a follower that reconnects can still explain the gap.
       */
      type: 'retry-attempt'
      turn: number
      step: number
      attempt: number
      code: string
      message: string
      delay_ms: number
    }

export interface SessionEnvelope {
  seq: number
  time: number
}

export type Envelope = SessionEnvelope & SessionEvent

export interface SessionHeader {
  type: 'session'
  version: number
  id: string
  created_at: number
  cwd: string
  sandbox: boolean
  /** Project this session belongs to; absent on legacy logs. */
  project_id?: string
  parent_session?: string
  agent_preset?: string
  subagent?: SubagentDescriptor
}

export interface SessionSummary {
  id: string
  created_at: number
  /** 最近一次活动时间（会话日志 mtime）；侧栏按它排序与显示相对时间。 */
  updated_at?: number
  excerpt: string | null
  title: string | null
  cwd?: string
  sandbox?: boolean
  cwd_alive?: boolean
  project_id?: string
  parent_session?: string
  subagent?: SubagentDescriptor
  agent_preset?: string
  /**
   * 会话最后实际使用的模型（全会话折叠得出）。切换会话时输入框恢复到它，
   * 而不是沿用上一个会话的模型。缺省 = 该会话从未发过请求。
   */
  last_selection?: ModelSelection
}

export interface SessionTotals {
  turnMs: number
  turns: number
  steps: number
  toolCalls: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  reasoningTokens: number
}

export interface SessionPage {
  header: SessionHeader
  events: Envelope[]
  /** 展示事件总数：流式增量不计入分页窗口。 */
  total: number
  hasMoreBefore: boolean
  anchors: { seq: number; text: string }[]
  totals: SessionTotals
  /**
   * 会话最后实际使用的模型（全会话投影，与分页窗口无关）。
   *
   * 只能由服务端给出：request-header 仅在请求形态变化时落盘，长会话的尾部
   * 窗口里可能一条都没有，前端只扫描窗口时恢复不出模型与思考强度，切换会话
   * 就会退回上一个会话的选择。
   */
  last_selection?: ModelSelection
  /**
   * The session's last permission choice (whole-session projection).
   *
   * Same failure mode as `last_selection`: the permission rows sit at the
   * point where the user switched modes, so a long session's tail window no
   * longer contains them. Without this projection the UI falls back to its
   * default while the backend keeps enforcing the real mode.
   */
  last_permission?: PermissionMode | 'approve-for-me'
}

export interface ToolOutput {
  content: string
  isError: boolean
  meta?: unknown
  errorIdentity?: { name: string; code: string }
  truncation?: { total_chars: number; shown_chars: number }
}

export interface ModelProviderGroup {
  id: string
  name: string
  models: {
    id: string
    name: string
    description?: string
    contextWindow?: number
    inputModalities?: string[]
    thinkingSupported?: boolean
    reasoning?: { efforts: { id: string; name: string; description?: string }[]; defaultEffort?: string }
  }[]
}

export interface ModelCatalog {
  routableProviders: string[]
  groups: ModelProviderGroup[]
  failures: { id: string; name: string; message: string }[]
}
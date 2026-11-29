// Tool-result budgets and the artifact store behind `read_tool_output`.
//
// One character cap for every tool does two bad things: a command dump loses
// the part that matters (the tail), and a small search result is padded out to
// the same ceiling. Each tool therefore has its own budget and preview
// direction, and anything over budget keeps its full text in a session
// artifact the model can page through instead of asking for a re-run.

import { isRecord } from '../core/util.ts'
import type { ToolCallRef, ToolOutput } from '../core/wire.ts'
import type { SessionStore } from '../session/store.ts'

export interface ToolOutputBudget {
  /** Characters kept in the model-visible preview. */
  max: number
  /** Characters kept from the head of the output. */
  head: number
  /** Characters kept from the tail of the output. */
  tail: number
}

/** Default for tools whose output is prose or a short list. */
const DEFAULT_BUDGET: ToolOutputBudget = { max: 32_000, head: 32_000, tail: 0 }

/**
 * Per-tool budgets. Command-like tools keep their tail (errors and summaries
 * land there); search-like tools keep their head (hits are ordered).
 */
const BUDGETS: Record<string, ToolOutputBudget> = {
  bash: { max: 30_000, head: 4_000, tail: 26_000 },
  run_checks: { max: 30_000, head: 4_000, tail: 26_000 },
  job_output: { max: 30_000, head: 4_000, tail: 26_000 },
  grep: { max: 20_000, head: 20_000, tail: 0 },
  glob: { max: 20_000, head: 20_000, tail: 0 },
  ls: { max: 20_000, head: 20_000, tail: 0 },
  read_file: { max: 32_000, head: 32_000, tail: 0 },
  web_fetch: { max: 32_000, head: 32_000, tail: 0 },
}

export function budgetFor(tool: string): ToolOutputBudget {
  return BUDGETS[tool] ?? DEFAULT_BUDGET
}

export interface OutputStore {
  /** Persist the full text; returns the artifact id the model pages through. */
  save(sessionId: string, callId: string, content: string): string | null
  /** Read a whole artifact back; null when it does not exist. */
  read(sessionId: string, id: string): string | null
}

const ARTIFACT_ID = /^[A-Za-z0-9_-]{1,120}$/

export function outputArtifactId(meta: unknown): string | undefined {
  if (!isRecord(meta) || !isRecord(meta.outputArtifact)) return undefined
  const id = meta.outputArtifact.output_id
  return typeof id === 'string' && ARTIFACT_ID.test(id) ? id : undefined
}

function artifactName(id: string): string {
  return `tool-output-${id}.txt`
}

/** Session-scoped artifact store: `<home>/sessions/<id>/tool-output-<call>.txt`. */
export class SessionOutputStore implements OutputStore {
  private readonly store: SessionStore

  constructor(store: SessionStore) {
    this.store = store
  }

  save(sessionId: string, callId: string, content: string): string | null {
    const base = callId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 100)
    if (base === '') return null
    try {
      // Call ids repeat across turns (models like `call_0`); never let a new
      // artifact shadow an older pointer the model may still be paging.
      let id = base
      for (let suffix = 2; this.store.readAuxiliary(sessionId, artifactName(id)) !== null; suffix += 1) {
        id = `${base}-${suffix}`
        if (suffix > 1_000) return null
      }
      this.store.writeAuxiliary(sessionId, artifactName(id), content)
      return id
    } catch {
      // Losing the artifact must not lose the result: the caller falls back to
      // a plain truncation notice.
      return null
    }
  }

  read(sessionId: string, id: string): string | null {
    if (!ARTIFACT_ID.test(id)) return null
    return this.store.readAuxiliary(sessionId, artifactName(id))
  }
}

/** Merge an artifact pointer into a result's existing meta. */
export function withOutputArtifact(
  meta: unknown,
  artifact: { output_id: string; chars: number },
): unknown {
  if (typeof meta === 'object' && meta !== null && !Array.isArray(meta)) {
    return { ...(meta as Record<string, unknown>), outputArtifact: artifact }
  }
  return { outputArtifact: artifact }
}

/** Aggregate preview body budget per tool step, in Unicode code points (not provider tokens). */
const STEP_PREVIEW_CHARS = 32_000
const MIN_RESULT_CHARS = 512

interface Demand {
  index: number
  size: number
  wanted: number
  shared: boolean
}

/** Give short results their exact size before sharing the remainder among the large ones. */
function allocatePreviews(demands: Demand[], window: number | undefined): number[] {
  const limits = demands.map((row) => row.wanted)
  const shared = demands.filter((row) => row.shared)
  if (shared.length === 0) return limits
  const stepLimit = window !== undefined && Number.isFinite(window) && window > 0
    ? Math.min(STEP_PREVIEW_CHARS, Math.max(4_096, Math.floor(window / 4)))
    : STEP_PREVIEW_CHARS
  const reserved = demands.reduce((sum, row) => sum + (row.shared ? 0 : row.wanted), 0)
  // Status/error records must stay intelligible even when their size, or the
  // number of calls, makes the step target impossible. It is a soft target.
  let remaining = Math.max(stepLimit - reserved, MIN_RESULT_CHARS * shared.length)
  shared.sort((a, b) => a.wanted - b.wanted || a.index - b.index)
  for (const [rank, row] of shared.entries()) {
    const allowance = Math.min(row.wanted, Math.floor(remaining / (shared.length - rank)))
    limits[row.index] = allowance
    remaining -= allowance
  }
  return limits
}

/** Only bulk, recoverable evidence competes for the step budget. Control-plane replies do not. */
const SHARED_TOOLS = new Set(['read_file', 'grep', 'glob', 'ls', 'bash', 'run_checks', 'web_fetch'])

export function budgetStepOutputs(
  calls: readonly ToolCallRef[],
  outputs: readonly ToolOutput[],
  options: { sessionId: string; store: OutputStore; contextWindow?: number; canPage: boolean },
): ToolOutput[] {
  const demands = outputs.map((output, index): Demand => {
    const name = calls[index]!.name
    let size = 0
    for (const _ of output.content) size++
    const meta = output.meta
    const diagnostic = output.isError || (isRecord(meta) &&
      (meta.evidence_complete === false || (typeof meta.exit_code === 'number' && meta.exit_code !== 0)))
    return { index, size, wanted: Math.min(size, budgetFor(name).max),
      shared: options.canPage && SHARED_TOOLS.has(name) && !diagnostic && !output.truncation }
  })
  const limits = allocatePreviews(demands, options.contextWindow)
  return outputs.map((output, index) => {
    const size = demands[index]!.size
    let max = limits[index]!
    if (size <= max) return output
    const call = calls[index]!
    const policy = budgetFor(call.name)
    const id = options.store.save(options.sessionId, call.id, output.content)
    if (id === null) {
      // If a new, smaller preview cannot be paged, retain the old per-tool
      // allowance. Never discard recoverable evidence just to meet the target.
      max = policy.max
      if (size <= max) return output
    }
    const preview = renderPreview(output.content, { ...policy, max }, id, options.canPage)
    return {
      ...output,
      content: preview.content,
      truncation: { total_chars: size, shown_chars: preview.shownChars },
      ...(id === null ? {} : { meta: withOutputArtifact(output.meta, { output_id: id, chars: size }) }),
    }
  })
}

export interface RenderedPreview {
  content: string
  shownChars: number
}

/**
 * Cut an oversized result down to its budget and point at the artifact.
 *
 * The notice is built first so the preview never pushes the result back over
 * the budget it was trimmed to.
 */
export function renderPreview(
  content: string,
  budget: ToolOutputBudget,
  artifactId: string | null,
  canPage = true,
): RenderedPreview {
  const chars = Array.from(content)
  const total = chars.length
  if (total <= budget.max) return { content, shownChars: total }
  const noticeFor = (shown: number): string =>
    artifactId === null
      ? `\n\n…[输出已截断:共 ${total} 字符,仅显示 ${shown} 字符。请缩小范围(更精确的 pattern/path),或用 offset/limit 分页获取剩余内容]`
      : canPage
        ? `\n\n…[输出已截断:共 ${total} 字符,已显示 ${shown} 字符。完整内容保存为产物 ${artifactId},用 read_tool_output(output_id="${artifactId}", offset=1) 分页回读]`
        : `\n\n…[输出已截断:共 ${total} 字符,已显示 ${shown} 字符。完整内容保存为会话产物 ${artifactId};当前工具集不支持回读产物]`

  // Reserve both separators before slicing. Trimming a joined string from the
  // end would drop the final diagnostic line of command output.
  const noticeSize = Array.from(noticeFor(total)).length
  const omission = '\n…[中间部分省略]…\n'
  const withTail = budget.tail > 0 && budget.head > 0 && budget.max > noticeSize + omission.length + 1
  const marker = withTail ? omission : ''
  const room = Math.max(0, budget.max - noticeSize - marker.length)
  const headChars = withTail
    ? Math.max(1, Math.floor(room * budget.head / (budget.head + budget.tail)))
    : budget.head > 0 ? room : 0
  const tailChars = budget.tail > 0 ? room - headChars : 0
  const shownChars = headChars + tailChars
  const head = chars.slice(0, headChars).join('')
  const tail = tailChars > 0 ? chars.slice(-tailChars).join('') : ''
  return { content: `${head}${marker}${tail}${noticeFor(shownChars)}`, shownChars }
}
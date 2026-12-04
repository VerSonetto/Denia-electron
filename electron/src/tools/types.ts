// Tool protocol shared by every model-facing tool.

import type { ChildProcess } from 'node:child_process'
import path from 'node:path'

import type { ModelSelection, SessionEvent, ToolOutput, ToolSchema } from '../core/wire.ts'
import type { PermissionState } from '../core/permission.ts'
import type { ReadStateStore } from './read-state.ts'
import type { OutputStore } from '../agent/tool-output.ts'
import type { AskBridge } from '../agent/ask.ts'

/** A live foreground child handed to the job registry on timeout. */
export interface AdoptJobInput {
  owner: string
  cwd: string
  roots?: readonly string[]
  command: string
  label?: string
  child: ChildProcess
  /** Output captured before adoption, in the shape `job_output` returns. */
  output: string
  startedAt?: number
  /** 0 (and undefined) disable the timeout; a positive value starts one now. */
  timeoutMs?: number
}

/** The slice of the job manager the `bash` tool needs for background runs. */
export interface BackgroundJobs {
  start(input: {
    owner: string
    cwd: string
    roots?: readonly string[]
    command: string
    label?: string
    timeoutMs?: number
    permission?: PermissionState
    cancel?: AbortSignal
  }): unknown
  /** Take over a still-running foreground child; returns the registered job. */
  adopt?(input: AdoptJobInput): { id: string }
}

/** Backups taken by the host right before a write tool overwrites a file. */
export interface FileHistoryBackend {
  /** Throws when the original file could not be backed up; the write must not proceed. */
  trackBeforeWrite(file: string): void
}

/**
 * Per-turn net-change recorder. The driver binds one instance to a turn and
 * tools only report the path immediately before their first write.
 */
export interface TurnChangeBackend {
  beforeWrite(file: string): void
}

export interface ToolContext {
  sessionId: string
  /** The model call this execution belongs to (used by live output events). */
  callId: string
  /** Primary project directory; relative paths anchor here. */
  cwd: string
  /**
   * Every directory of the session's project. `cwd` is always one of them.
   * Relative paths still anchor at `cwd`; the sandbox boundary and default
   * search scope cover all roots.
   */
  roots: string[]
  /** Confine file access to the project roots (mirrors the `confined` flag). */
  confined: boolean
  cancel: AbortSignal
  /** Model selection of the current turn (subagent dispatch inherits it). */
  selection?: ModelSelection
  /** Permission state the call was judged under. */
  permission?: PermissionState
  /** Project memory directory (writes here are harness behavior). */
  memoryRoot?: string | null
  /** Background-job manager, when the deployment has one. */
  jobs?: BackgroundJobs
  /** File-history backend: back up the original bytes before a write tool runs. */
  fileHistory?: FileHistoryBackend
  /** Optional per-turn net-change recorder. */
  turnChanges?: TurnChangeBackend
  /** Log-only event sink (todo snapshots, live bash output). */
  emit(event: SessionEvent): void
  /** Session-wide read de-duplication state (absent in tests without a driver). */
  readState?: ReadStateStore
  /** Artifacts of oversized tool output, pageable with `read_tool_output`. */
  outputStore?: OutputStore
  /** Human question channel (`ask`); absent when the deployment cannot ask. */
  ask?: AskBridge
}

export interface Tool {
  schema: ToolSchema
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutput>
}

export class ToolArgumentError extends Error {}

export function toolError(message: string, hint?: string): ToolOutput {
  return {
    content: `[工具错误] ${message}${hint ? `\n建议:${hint}` : ''}`,
    isError: true,
    errorIdentity: { name: 'tool-error', code: 'tool-error' },
  }
}

export function textOutput(text: string, meta?: unknown): ToolOutput {
  return { content: text, isError: false, ...(meta === undefined ? {} : { meta }) }
}

/** Resolve a model-provided path and enforce the project boundary. */
export function resolvePath(
  cwd: string,
  raw: string,
  confined: boolean,
  roots?: readonly string[],
): string {
  if (!raw || raw.trim().length === 0) {
    throw new ToolArgumentError('path 不能为空')
  }
  const resolved = path.resolve(cwd, raw)
  if (!confined) return resolved
  const allowed = roots && roots.length > 0 ? roots : [cwd]
  const inside = allowed.some((root) => {
    const relative = path.relative(root, resolved)
    if (relative === '') return true
    if (path.isAbsolute(relative)) return false
    return (
      relative !== '..' &&
      !relative.startsWith('..' + path.sep) &&
      !(process.platform === 'win32' && relative.startsWith('../'))
    )
  })
  if (!inside) {
    throw new ToolArgumentError('沙箱开启时路径必须落在项目目录内')
  }
  return resolved
}

export function expectString(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== 'string') throw new ToolArgumentError(`${key} 必须是字符串`)
  return value
}

export function optionalString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key]
  return typeof value === 'string' ? value : undefined
}

export function optionalNumber(args: Record<string, unknown>, key: string): number | undefined {
  const value = args[key]
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

export function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
  const value = args[key]
  return typeof value === 'boolean' ? value : undefined
}

/** Pretty-print a JSON schema object for the model. */
export function schema(name: string, description: string, parameters: unknown): ToolSchema {
  return { name, description, parameters }
}
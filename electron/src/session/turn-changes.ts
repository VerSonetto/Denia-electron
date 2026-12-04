// Per-turn net file changes, recorded beside the session log.
//
// The transcript's `produced` projection only knows tool arguments. That is
// enough for a quick summary, but not for a truthful "what did this turn
// change?" answer: write_file has no old bytes, and adding every edit in a
// turn turns a revert into fake +/- lines. The recorder here captures the
// first pre-write bytes of each file in a turn and compares them with the
// final bytes when the turn closes. The result is a net diff.
//
// The record is intentionally read-only. Denia does not implement undo or
// patch reapplication here; this file only observes and stores.

import fs from 'node:fs'
import path from 'node:path'

import type { SessionStore } from './store.ts'

/** One rendered line; shape-compatible with the web DiffCard. */
export interface TurnDiffLine {
  kind: 'context' | 'del' | 'add'
  text: string
  oldNo?: number
  newNo?: number
  fold?: boolean
  hidden?: TurnDiffLine[]
}

/** One file's net hunk set. `path` is display-relative when possible. */
export interface TurnChangeHunk {
  path: string
  startLine: number
  lines: TurnDiffLine[]
  removed: number
  added: number
  skipped: number
}

export type TurnChangeKind = 'added' | 'modified' | 'deleted' | 'binary' | 'tooLarge'

export interface TurnChangedFile {
  /** Path relative to a project root, with `/` separators when inside one. */
  path: string
  /** Owning project directory when the project has more than one root. */
  root?: string
  kind: TurnChangeKind
  added: number
  removed: number
  hunks: TurnChangeHunk[]
}

export interface TurnChangeSet {
  turn: number
  status: 'recorded' | 'partial'
  /** What the recorder observed. The UI can explain the coverage honestly. */
  source: 'file-tools'
  files: TurnChangedFile[]
  added: number
  removed: number
  truncated: boolean
  at: number
}

interface CapturedFile {
  /** Absolute path as the tool resolved it (display casing preserved). */
  file: string
  /** null = the file did not exist before the first write. */
  content: Buffer | null
  tooLarge: boolean
}

const RECORD_PREFIX = 'turn-changes-'
const MAX_FILE_BYTES = 1024 * 1024
const MAX_TOTAL_CAPTURE_BYTES = 8 * 1024 * 1024
const MAX_DIFF_LINES = 4_000
const CONTEXT = 3
const MAX_UNCHANGED_LINES = 40
const LCS_CELL_BUDGET = 250_000

function recordName(turn: number): string {
  return `${RECORD_PREFIX}${turn}.json`
}

function validTurn(turn: number): boolean {
  return Number.isSafeInteger(turn) && turn > 0
}

function keyOf(file: string): string {
  const resolved = path.normalize(path.resolve(file))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** Project-relative display path; absolute only for files outside every root. */
function displayPath(roots: readonly string[], file: string): { path: string; root?: string } {
  const resolved = path.normalize(path.resolve(file))
  for (const root of roots) {
    const base = path.normalize(path.resolve(root))
    const relative = path.relative(base, resolved)
    if (relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
      return {
        path: relative.split(path.sep).join('/'),
        ...(roots.length > 1 ? { root: base } : {}),
      }
    }
  }
  return { path: resolved.split(path.sep).join('/') }
}

function readCaptured(file: string): CapturedFile {
  let stat: fs.Stats
  try {
    stat = fs.statSync(file)
  } catch {
    return { file, content: null, tooLarge: false }
  }
  if (!stat.isFile()) return { file, content: null, tooLarge: true }
  if (stat.size > MAX_FILE_BYTES) return { file, content: null, tooLarge: true }
  try {
    return { file, content: fs.readFileSync(file), tooLarge: false }
  } catch {
    return { file, content: null, tooLarge: true }
  }
}

function isBinary(content: Buffer | null): boolean {
  if (content === null) return false
  const sample = content.subarray(0, Math.min(content.length, 8_192))
  return sample.includes(0)
}

function splitLines(text: string): string[] {
  return text === ''
    ? []
    : text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
}

type MidLine = { kind: 'same' | 'del' | 'add'; text: string }

/** LCS over the middle section; a large section degrades to replacement. */
function lcsSplit(oldLines: string[], newLines: string[]): MidLine[] {
  const n = oldLines.length
  const m = newLines.length
  if (n === 0) return newLines.map((text) => ({ kind: 'add' as const, text }))
  if (m === 0) return oldLines.map((text) => ({ kind: 'del' as const, text }))
  if (n * m > LCS_CELL_BUDGET) {
    return [
      ...oldLines.map((text) => ({ kind: 'del' as const, text })),
      ...newLines.map((text) => ({ kind: 'add' as const, text })),
    ]
  }
  const table: Uint32Array[] = []
  let previous = new Uint32Array(m + 1)
  let current = new Uint32Array(m + 1)
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      current[j] = oldLines[i - 1] === newLines[j - 1]
        ? previous[j - 1]! + 1
        : Math.max(previous[j]!, current[j - 1]!)
    }
    table.push(current.slice())
    const swap = previous
    previous = current
    current = swap
    current.fill(0)
  }
  const out: MidLine[] = []
  let i = n
  let j = m
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && oldLines[i - 1] === newLines[j - 1]) {
      out.push({ kind: 'same', text: oldLines[i - 1]! })
      i -= 1
      j -= 1
      continue
    }
    if (i === 0) {
      out.push({ kind: 'add', text: newLines[j - 1]! })
      j -= 1
      continue
    }
    if (j === 0) {
      out.push({ kind: 'del', text: oldLines[i - 1]! })
      i -= 1
      continue
    }
    const up = i >= 2 ? table[i - 2]![j]! : 0
    const left = table[i - 1]![j - 1]!
    if (left >= up) {
      out.push({ kind: 'add', text: newLines[j - 1]! })
      j -= 1
    } else {
      out.push({ kind: 'del', text: oldLines[i - 1]! })
      i -= 1
    }
  }
  out.reverse()
  return out
}

function foldUnchanged(lines: TurnDiffLine[]): { lines: TurnDiffLine[]; skipped: number } {
  if (lines.length <= MAX_UNCHANGED_LINES) return { lines, skipped: 0 }
  const keep = new Array<boolean>(lines.length).fill(false)
  let changed = false
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index]!.kind === 'context') continue
    changed = true
    for (
      let cursor = Math.max(0, index - CONTEXT);
      cursor <= Math.min(lines.length - 1, index + CONTEXT);
      cursor += 1
    ) {
      keep[cursor] = true
    }
  }
  if (!changed) {
    for (let index = 0; index < Math.min(CONTEXT, lines.length); index += 1) keep[index] = true
    for (let index = Math.max(0, lines.length - CONTEXT); index < lines.length; index += 1) keep[index] = true
  }
  const out: TurnDiffLine[] = []
  let skipped = 0
  for (let index = 0; index < lines.length;) {
    if (keep[index]) {
      out.push(lines[index]!)
      index += 1
      continue
    }
    let end = index
    while (end < lines.length && !keep[end]) end += 1
    const hidden = lines.slice(index, end)
    const first = hidden[0]!
    out.push({
      kind: 'context',
      text: '',
      ...(first.oldNo === undefined ? {} : { oldNo: first.oldNo }),
      ...(first.newNo === undefined ? {} : { newNo: first.newNo }),
      fold: true,
      hidden,
    })
    skipped += hidden.length
    index = end
  }
  return { lines: out, skipped }
}

/** Line-level net diff from a before/after pair. */
function diffLines(displayPathValue: string, oldText: string, newText: string): TurnChangeHunk {
  const oldLines = splitLines(oldText)
  const newLines = splitLines(newText)
  let head = 0
  while (head < oldLines.length && head < newLines.length && oldLines[head] === newLines[head]) head += 1
  let tail = 0
  while (
    tail < oldLines.length - head &&
    tail < newLines.length - head &&
    oldLines[oldLines.length - 1 - tail] === newLines[newLines.length - 1 - tail]
  ) {
    tail += 1
  }
  const middleOld = oldLines.slice(head, oldLines.length - tail)
  const middleNew = newLines.slice(head, newLines.length - tail)
  const middle = lcsSplit(middleOld, middleNew)
  const lines: TurnDiffLine[] = []
  for (let index = 0; index < head; index += 1) {
    lines.push({
      kind: 'context',
      text: oldLines[index]!,
      oldNo: index + 1,
      newNo: index + 1,
    })
  }
  let oldNo = head + 1
  let newNo = head + 1
  let added = 0
  let removed = 0
  for (const item of middle) {
    if (item.kind === 'same') {
      lines.push({ kind: 'context', text: item.text, oldNo: oldNo++, newNo: newNo++ })
    } else if (item.kind === 'del') {
      lines.push({ kind: 'del', text: item.text, oldNo: oldNo++ })
      removed += 1
    } else {
      lines.push({ kind: 'add', text: item.text, newNo: newNo++ })
      added += 1
    }
  }
  const tailStart = head + middleOld.length + 1
  for (let index = 0; index < tail; index += 1) {
    lines.push({
      kind: 'context',
      text: oldLines[oldLines.length - tail + index]!,
      oldNo: tailStart + index,
      newNo: tailStart + index,
    })
  }
  const folded = foldUnchanged(lines)
  return {
    path: displayPathValue,
    startLine: 1,
    lines: folded.lines,
    added,
    removed,
    skipped: folded.skipped,
  }
}

/**
 * Captures pre-write contents for one turn. The driver owns one instance per
 * turn and passes it through ToolContext; tools call `beforeWrite` before the
 * first filesystem write.
 */
export class TurnChangeRecorder {
  private readonly store: SessionStore
  private readonly sessionId: string
  private readonly turn: number
  private readonly roots: readonly string[]
  private readonly captured = new Map<string, CapturedFile>()
  private capturedBytes = 0
  private partial = false

  constructor(
    store: SessionStore,
    sessionId: string,
    turn: number,
    roots: readonly string[],
  ) {
    this.store = store
    this.sessionId = sessionId
    this.turn = turn
    this.roots = roots
  }

  /** Record the bytes before a write. Repeated calls for one file are no-ops. */
  beforeWrite(file: string): void {
    const key = keyOf(file)
    if (this.captured.has(key)) return
    const captured = readCaptured(file)
    if (captured.tooLarge) {
      this.partial = true
      this.captured.set(key, captured)
      return
    }
    const bytes = captured.content?.length ?? 0
    if (this.capturedBytes + bytes > MAX_TOTAL_CAPTURE_BYTES) {
      this.partial = true
      this.captured.set(key, { file, content: null, tooLarge: true })
      return
    }
    this.capturedBytes += bytes
    this.captured.set(key, captured)
  }

  /** Compare the captured bytes with disk and persist one turn record. */
  finish(complete = true): TurnChangeSet {
    // An aborted/errored turn may still have a tool finishing after the loop
    // unwinds; the record is useful, but must not pretend to be complete.
    if (!complete) this.partial = true
    const files: TurnChangedFile[] = []
    let added = 0
    let removed = 0
    let truncated = false

    for (const before of this.captured.values()) {
      const file = before.file
      const after = readCaptured(file)
      const display = displayPath(this.roots, file)
      if (before.tooLarge || after.tooLarge) {
        this.partial = true
        files.push({
          path: display.path,
          ...(display.root ? { root: display.root } : {}),
          kind: 'tooLarge',
          added: 0,
          removed: 0,
          hunks: [],
        })
        continue
      }
      if (before.content === null && after.content === null) continue
      if (before.content !== null && after.content !== null && before.content.equals(after.content)) continue
      if (isBinary(before.content) || isBinary(after.content)) {
        this.partial = true
        files.push({
          path: display.path,
          ...(display.root ? { root: display.root } : {}),
          kind: 'binary',
          added: 0,
          removed: 0,
          hunks: [],
        })
        continue
      }
      const oldText = before.content?.toString('utf8') ?? ''
      const newText = after.content?.toString('utf8') ?? ''
      const hunk = diffLines(display.path, oldText, newText)
      if (hunk.added === 0 && hunk.removed === 0) continue
      const baseKind: TurnChangeKind = before.content === null
        ? 'added'
        : after.content === null
          ? 'deleted'
          : 'modified'
      // Keep the accurate counts, but do not store an unbounded hunk body.
      // The file row still says why the diff is unavailable.
      const tooManyLines = hunk.lines.length > MAX_DIFF_LINES
      if (tooManyLines) {
        this.partial = true
        truncated = true
      }
      const kind: TurnChangeKind = tooManyLines ? 'tooLarge' : baseKind
      added += hunk.added
      removed += hunk.removed
      files.push({
        path: display.path,
        ...(display.root ? { root: display.root } : {}),
        kind,
        added: hunk.added,
        removed: hunk.removed,
        hunks: tooManyLines ? [] : [hunk],
      })
    }

    files.sort((left, right) => left.path.localeCompare(right.path))
    const record: TurnChangeSet = {
      turn: this.turn,
      status: this.partial ? 'partial' : 'recorded',
      source: 'file-tools',
      files,
      added,
      removed,
      truncated,
      at: Date.now(),
    }
    if (validTurn(this.turn)) {
      this.store.writeAuxiliary(this.sessionId, recordName(this.turn), JSON.stringify(record))
    }
    return record
  }
}

/**
 * Drop turn records for a branch that no longer exists (rewind). A later turn
 * with the same number must not read an old branch's summary.
 */
export function removeTurnChangesAfter(
  store: SessionStore,
  sessionId: string,
  maxTurn: number,
): void {
  const pattern = /^turn-changes-(\d+)\.json$/
  for (const name of store.listAuxiliary(sessionId)) {
    const match = pattern.exec(name)
    if (!match) continue
    if (Number(match[1]) > maxTurn) store.deleteAuxiliary(sessionId, name)
  }
}

/** Read a persisted record; missing or malformed records are treated as absent. */
export function readTurnChanges(
  store: SessionStore,
  sessionId: string,
  turn: number,
): TurnChangeSet | null {
  if (!validTurn(turn)) return null
  const text = store.readAuxiliary(sessionId, recordName(turn))
  if (text === null) return null
  try {
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed !== 'object' || parsed === null) return null
    const record = parsed as Partial<TurnChangeSet>
    if (record.turn !== turn || !Array.isArray(record.files)) return null
    return record as TurnChangeSet
  } catch {
    return null
  }
}

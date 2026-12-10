// File rewind history: back up a file before a tool overwrites it, pin the
// state to every user message (a checkpoint), and restore it on rewind.
//
// v2 layout: `<home>/file-history/<session_id>/snapshots.json` is the session
// index, and `<home>/file-history/blobs|deltas` is a global content-addressed
// store. A version is identified by the SHA-256 of its raw bytes. Full
// versions are zstd frames; a derived version stores only a zstd frame
// compressed with its parent version's raw bytes as the dictionary. The same
// content is shared across sessions, which matters because independent
// sessions commonly capture the same untouched file.
//
// Existing v1 sessions (the array-shaped index used by earlier builds) are
// migrated lazily: every referenced backup is packed into the content store,
// the index is rewritten, and the old full copies are deleted. The v2 index is
// written atomically, so a failed migration leaves the v1 data untouched.
//
// Safety rule for rewinding to a checkpoint that predates a file's first
// tracked edit: that checkpoint has no entry for the file, which does not mean
// "the file did not exist" — it just was never touched by a write tool yet.
// Deleting it would destroy a pre-existing file. Instead the oldest captured
// version of that file is used: files that existed then are restored to that
// content, and only files whose first captured state was "missing" are
// deleted.

import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import zlib from 'node:zlib'

import type { FileHistoryBackend } from '../tools/types.ts'
import { safeJoin, assertSafeName } from '../core/paths.ts'
import { errorMessage, isRecord } from '../core/util.ts'

const INDEX_FILE = 'snapshots.json'
const FORMAT_V2 = 2
/** A delta chain is cheap to walk, but cap it so one restore stays bounded. */
const KEYFRAME_INTERVAL = 16
/** Above this size a full version is compressed with a faster level. */
const LARGE_VERSION_BYTES = 8 * 1024 * 1024
/** Do not build deltas above this size: dictionary memory must stay bounded. */
const MAX_DELTA_SOURCE_BYTES = 8 * 1024 * 1024
const RAW_CACHE_BYTES = 64 * 1024 * 1024
const ORPHAN_DIR_GRACE_MS = 24 * 60 * 60 * 1000
const BLOB_GRACE_MS = 60 * 60 * 1000
const MIGRATE_IDLE_MS = 10 * 60 * 1000
const ZSTD_LEVEL = 9
const ZSTD_LARGE_LEVEL = 3

interface ZstdCompressOptions {
  dictionary?: Buffer
  params?: Record<number, number>
}

const zstdCompress: ((data: Buffer, options?: ZstdCompressOptions) => Buffer) | null =
  typeof zlib.zstdCompressSync === 'function'
    ? (data, options) => zlib.zstdCompressSync(data, options as never)
    : null
const zstdDecompress: ((data: Buffer, options?: { dictionary?: Buffer }) => Buffer) | null =
  typeof zlib.zstdDecompressSync === 'function'
    ? (data, options) => zlib.zstdDecompressSync(data, options as never)
    : null

/** One file at one snapshot time; `backup: null` means the file was missing. */
export interface FileVersion {
  /** v1: backup filename; v2: SHA-256 content id; null: missing. */
  backup: string | null
  version: number
  /** Byte size of the content; used to skip reads and restores. */
  size?: number
  /** Source file mtime at capture; only a fast-path hint, never correctness. */
  mtime?: number
  /** Source file ctime at capture; catches same-size writes with a stale mtime. */
  ctime?: number
  /** Source file mode at capture, reapplied after a restore when possible. */
  mode?: number
}

/** File state pinned to one user message (seq of that message). */
export interface FileSnapshot {
  message_seq: number
  time: number
  files: Record<string, FileVersion>
}

export interface FileDiffEntry {
  /** Path relative to its project root (absolute when outside every root). */
  path: string
  /** Owning project directory, present only for multi-directory projects. */
  root?: string
  action: 'restore' | 'delete'
}

interface SessionHistory {
  /** Project directories; the first one is the session's primary anchor. */
  roots: string[]
  format: 1 | 2
  corrupt: boolean
  tracked: Set<string>
  /** Versions of the current (not yet closed) snapshot. */
  current: Map<string, FileVersion>
  snapshots: FileSnapshot[]
}

interface ParsedIndex {
  format: 0 | 1 | 2
  snapshots: FileSnapshot[]
  corrupt: boolean
}

export interface SweepResult {
  removedDirs: number
  removedFiles: number
  freedBytes: number
}

type FullExt = '.zst' | '.zz'

/**
 * Global content-addressed store. Full frames live under `blobs/`, dictionary
 * frames under `deltas/`; a delta sidecar names the parent used to decode it.
 */
class VersionStore {
  private readonly blobsDir: string
  private readonly deltasDir: string
  private readonly cache = new Map<string, Buffer>()
  private cacheBytes = 0

  constructor(root: string) {
    this.blobsDir = path.join(root, 'blobs')
    this.deltasDir = path.join(root, 'deltas')
  }

  /** Store raw content, preferring a delta against `parent` when it pays off. */
  writeVersion(raw: Buffer, parent: string | null, version: number): string {
    const sha = sha256(raw)
    if (this.hasFull(sha) || this.hasDelta(sha)) return sha

    if (
      zstdCompress !== null &&
      parent !== null &&
      raw.length <= MAX_DELTA_SOURCE_BYTES &&
      version % KEYFRAME_INTERVAL !== 0
    ) {
      try {
        if (this.canRead(parent)) {
          const dictionary = this.read(parent)
          const delta = zstdCompress(raw, {
            dictionary,
            params: { [zlib.constants.ZSTD_c_compressionLevel]: ZSTD_LEVEL },
          })
          const full = compressFull(raw)
          if (delta.length < full.data.length * 0.95) {
            const decoded = zstdDecompress!(delta, { dictionary })
            if (!decoded.equals(raw)) throw new Error('delta verification failed')
            this.writeAtomic(this.deltaPath(sha), delta)
            this.writeAtomic(
              this.deltaMetaPath(sha),
              Buffer.from(JSON.stringify({ parent, size: raw.length }), 'utf8'),
            )
            return sha
          }
          this.writeAtomic(this.fullPath(sha, full.ext), full.data)
          return sha
        }
      } catch {
        // Fall through to a full version. A failed delta must never fail a write.
      }
    }

    const full = compressFull(raw)
    this.writeAtomic(this.fullPath(sha, full.ext), full.data)
    return sha
  }

  /** True when a version can be decoded, including every delta ancestor. */
  canRead(sha: string, seen = new Set<string>()): boolean {
    if (seen.has(sha)) return false
    seen.add(sha)
    if (this.hasFull(sha)) return true
    if (!this.hasDelta(sha)) return false
    const parent = this.parentOf(sha)
    return parent !== null && this.canRead(parent, seen)
  }

  ensureReadable(sha: string): void {
    if (!this.canRead(sha)) throw new Error(`文件备份缺失: ${sha.slice(0, 12)}`)
  }

  /** Decode one version and verify its content id. */
  read(sha: string): Buffer {
    const cached = this.cache.get(sha)
    if (cached !== undefined) {
      this.cache.delete(sha)
      this.cache.set(sha, cached)
      return cached
    }

    const ext = this.fullExt(sha)
    let raw: Buffer
    if (ext !== null) {
      const frame = fs.readFileSync(this.fullPath(sha, ext))
      if (ext === '.zst') {
        if (zstdDecompress === null) throw new Error('当前运行时缺少 zstd 解压支持')
        raw = zstdDecompress(frame)
      } else {
        raw = zlib.inflateSync(frame)
      }
    } else if (this.hasDelta(sha)) {
      if (zstdDecompress === null) throw new Error('当前运行时缺少 zstd 解压支持')
      const parent = this.parentOf(sha)
      if (parent === null) throw new Error(`文件备份父版本缺失: ${sha.slice(0, 12)}`)
      raw = zstdDecompress(fs.readFileSync(this.deltaPath(sha)), { dictionary: this.read(parent) })
    } else {
      throw new Error(`文件备份缺失: ${sha.slice(0, 12)}`)
    }
    if (sha256(raw) !== sha) throw new Error(`文件备份校验失败: ${sha.slice(0, 12)}`)
    this.remember(sha, raw)
    return raw
  }

  /** Parent content id of a delta frame; null for a full frame or a broken one. */
  parentOf(sha: string): string | null {
    if (this.hasFull(sha)) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(fs.readFileSync(this.deltaMetaPath(sha), 'utf8')) as unknown
    } catch {
      return null
    }
    if (!isRecord(parsed) || typeof parsed.parent !== 'string') return null
    return /^[0-9a-f]{64}$/.test(parsed.parent) ? parsed.parent : null
  }

  hasFull(sha: string): boolean {
    return this.fullExt(sha) !== null
  }

  hasDelta(sha: string): boolean {
    return (
      /^[0-9a-f]{64}$/.test(sha) &&
      fs.existsSync(this.deltaPath(sha)) &&
      fs.existsSync(this.deltaMetaPath(sha))
    )
  }

  /** Every stored frame, with the content id parsed from its filename. */
  walkStored(visit: (file: string, sha: string, kind: 'full' | 'delta') => void): void {
    walkFiles(this.blobsDir, (file) => {
      const ext = path.extname(file)
      if (ext !== '.zst' && ext !== '.zz') return
      const sha = path.basename(file, ext)
      if (/^[0-9a-f]{64}$/.test(sha)) visit(file, sha, 'full')
    })
    walkFiles(this.deltasDir, (file) => {
      if (path.extname(file) !== '.zst') return
      const sha = path.basename(file, '.zst')
      if (/^[0-9a-f]{64}$/.test(sha)) visit(file, sha, 'delta')
    })
  }

  remove(sha: string, kind: 'full' | 'delta'): number {
    let bytes = 0
    const remove = (file: string): void => {
      try {
        bytes += fs.statSync(file).size
        fs.rmSync(file, { force: true })
      } catch {
        // Already gone or raced with another cleanup.
      }
    }
    if (kind === 'full') {
      const ext = this.fullExt(sha)
      if (ext !== null) remove(this.fullPath(sha, ext))
    } else {
      remove(this.deltaPath(sha))
      remove(this.deltaMetaPath(sha))
    }
    return bytes
  }

  clearCache(): void {
    this.cache.clear()
    this.cacheBytes = 0
  }

  private fullExt(sha: string): FullExt | null {
    if (!/^[0-9a-f]{64}$/.test(sha)) return null
    if (fs.existsSync(this.fullPath(sha, '.zst'))) return '.zst'
    if (fs.existsSync(this.fullPath(sha, '.zz'))) return '.zz'
    return null
  }

  private fullPath(sha: string, ext: FullExt): string {
    return path.join(this.blobsDir, sha.slice(0, 2), sha.slice(2, 4), `${sha}${ext}`)
  }

  private deltaPath(sha: string): string {
    return path.join(this.deltasDir, sha.slice(0, 2), sha.slice(2, 4), `${sha}.zst`)
  }

  private deltaMetaPath(sha: string): string {
    return path.join(this.deltasDir, sha.slice(0, 2), sha.slice(2, 4), `${sha}.json`)
  }

  private remember(sha: string, raw: Buffer): void {
    if (raw.length > RAW_CACHE_BYTES) return
    const previous = this.cache.get(sha)
    if (previous !== undefined) this.cacheBytes -= previous.length
    this.cache.set(sha, raw)
    this.cacheBytes += raw.length
    while (this.cacheBytes > RAW_CACHE_BYTES) {
      const oldest = this.cache.keys().next().value as string | undefined
      if (oldest === undefined) break
      const evicted = this.cache.get(oldest)
      this.cache.delete(oldest)
      if (evicted !== undefined) this.cacheBytes -= evicted.length
    }
  }

  private writeAtomic(file: string, data: Buffer): void {
    writeFileAtomic(file, data)
  }
}

export class FileHistoryStore {
  private readonly home: string
  private readonly root: string
  private readonly versions: VersionStore
  private readonly sessions = new Map<string, SessionHistory>()
  private sweepTimer: NodeJS.Timeout | null = null
  private maintenanceTimer: NodeJS.Timeout | null = null
  private maintaining = false
  private maintenanceStarted = false

  constructor(home: string) {
    this.home = home
    this.root = path.join(home, 'file-history')
    this.versions = new VersionStore(this.root)
  }

  /** Schedule startup GC and lazy v1 migration; safe to call once per host. */
  startMaintenance(delayMs = 5_000): void {
    if (this.maintenanceStarted) return
    this.maintenanceStarted = true
    this.maintenanceTimer = setTimeout(() => {
      this.maintenanceTimer = null
      void this.maintain()
    }, Math.max(0, delayMs))
    this.maintenanceTimer.unref()
  }

  stopMaintenance(): void {
    if (this.maintenanceTimer !== null) {
      clearTimeout(this.maintenanceTimer)
      this.maintenanceTimer = null
    }
    if (this.sweepTimer !== null) {
      clearTimeout(this.sweepTimer)
      this.sweepTimer = null
    }
  }

  /** Handle for write/edit tools; throws when a backup cannot be taken. */
  backend(sessionId: string, scope: string | readonly string[]): FileHistoryBackend {
    return {
      trackBeforeWrite: (file: string) => {
        this.trackBeforeWrite(sessionId, scope, file)
      },
    }
  }

  /** Delete a session's index and any v1 files; global blobs are swept. */
  deleteSession(sessionId: string): void {
    this.sessions.delete(sessionId)
    try {
      fs.rmSync(this.dirFor(sessionId), { recursive: true, force: true })
    } catch (error) {
      console.warn('[denia] 文件历史目录清理失败:', errorMessage(error))
    }
    this.scheduleSweep(0)
  }

  /** Run a full mark-and-sweep once. Exposed for tests and maintenance. */
  sweep(): SweepResult {
    const result: SweepResult = { removedDirs: 0, removedFiles: 0, freedBytes: 0 }
    const marked = new Set<string>()
    let globalUnsafe = false

    // Live sessions are authoritative. Their refs may not be on disk yet if a
    // persist is in flight, so they also protect their whole directory.
    for (const session of this.sessions.values()) {
      if (session.format === 2) {
        this.markSessionRefs(session, marked, () => {
          globalUnsafe = true
        })
      }
    }

    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(this.root, { withFileTypes: true })
    } catch {
      return result
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name === 'blobs' || entry.name === 'deltas') continue
      const sessionId = entry.name
      const dir = this.dirFor(sessionId)
      const live = this.sessions.get(sessionId)
      if (live !== undefined) continue

      // The session log is the authority: without it no rewind UI can ever
      // reach this history. Delete it whole (global blobs are swept below).
      const sessionLog = safeJoin(this.home, 'sessions', sessionId, 'session.jsonl')
      const historyMtime = mtimeOf(this.snapshotsFile(sessionId)) || mtimeOf(dir)
      if (!fs.existsSync(sessionLog) && Date.now() - historyMtime > ORPHAN_DIR_GRACE_MS) {
        const bytes = directoryBytes(dir)
        try {
          fs.rmSync(dir, { recursive: true, force: true })
          result.removedDirs += 1
          result.freedBytes += bytes
        } catch {
          // A locked file must not abort the whole sweep.
        }
        continue
      }

      const parsed = readIndex(this.snapshotsFile(sessionId), [])
      if (parsed.corrupt) {
        globalUnsafe = true
        continue
      }
      if (parsed.format === 0) {
        const sessionDir = safeJoin(this.home, 'sessions', sessionId)
        // A subagent has no user-message checkpoint, and a missing session was
        // deleted: both histories can never be referenced. A normal session
        // without an index gets a grace period in case an old writer is still
        // mid-turn.
        const dead =
          !fs.existsSync(sessionDir) ||
          fs.existsSync(path.join(sessionDir, 'subagent.json'))
        if (dead || Date.now() - mtimeOf(dir) > ORPHAN_DIR_GRACE_MS) {
          const bytes = directoryBytes(dir)
          try {
            fs.rmSync(dir, { recursive: true, force: true })
            result.removedDirs += 1
            result.freedBytes += bytes
          } catch {
            // Keep going: a locked file must not abort the whole sweep.
          }
        }
        continue
      }

      if (parsed.format === 2) {
        this.markSnapshots(parsed.snapshots, marked, () => {
          globalUnsafe = true
        })
        // v2 has no per-session backup files; leftovers are post-migration
        // copies or files from an older build.
        for (const file of readDirFiles(dir)) {
          if (file === INDEX_FILE) continue
          const full = path.join(dir, file)
          const bytes = sizeOf(full)
          try {
            fs.rmSync(full, { force: true })
            result.removedFiles += 1
            result.freedBytes += bytes
          } catch {
            // ignore
          }
        }
        continue
      }

      // v1: delete full copies no remaining checkpoint can reference.
      const referenced = new Set<string>()
      for (const snapshot of parsed.snapshots) {
        for (const version of Object.values(snapshot.files)) {
          if (version.backup !== null) referenced.add(version.backup)
        }
      }
      for (const file of readDirFiles(dir)) {
        if (file === INDEX_FILE) continue
        if (referenced.has(file)) continue
        const full = path.join(dir, file)
        if (Date.now() - mtimeOf(full) <= BLOB_GRACE_MS) continue
        const bytes = sizeOf(full)
        try {
          fs.rmSync(full, { force: true })
          result.removedFiles += 1
          result.freedBytes += bytes
        } catch {
          // ignore
        }
      }
    }

    if (!globalUnsafe) {
      this.versions.walkStored((file, sha, kind) => {
        if (marked.has(sha)) return
        if (Date.now() - mtimeOf(file) <= BLOB_GRACE_MS) return
        const bytes = this.versions.remove(sha, kind)
        if (bytes > 0) {
          result.removedFiles += 1
          result.freedBytes += bytes
        }
      })
    }
    return result
  }

  /**
   * One-shot maintenance: GC first (the biggest win), then pack idle v1
   * sessions into v2. Runs one session per turn so startup stays responsive.
   */
  async maintain(): Promise<void> {
    if (this.maintaining) return
    this.maintaining = true
    if (this.sweepTimer !== null) {
      clearTimeout(this.sweepTimer)
      this.sweepTimer = null
    }
    try {
      const swept = this.sweep()
      if (swept.removedDirs > 0 || swept.removedFiles > 0) {
        console.log(
          `[denia] 文件历史回收: ${swept.removedDirs} 个目录, ${swept.removedFiles} 个文件, ${formatBytes(swept.freedBytes)}`,
        )
      }

      let migrated = 0
      let migratedBytes = 0
      for (const sessionId of this.sessionDirs()) {
        if (this.sessions.has(sessionId)) continue
        const dir = this.dirFor(sessionId)
        if (Date.now() - mtimeOf(this.snapshotsFile(sessionId)) < MIGRATE_IDLE_MS) continue
        const cwd = readSessionCwd(this.home, sessionId)
        if (cwd === null) continue
        const parsed = readIndex(this.snapshotsFile(sessionId), [cwd])
        if (parsed.corrupt || parsed.format !== 1) continue
        const before = directoryBytes(dir)
        try {
          this.getOrCreate(sessionId, [cwd])
          this.sessions.delete(sessionId)
          migrated += 1
          migratedBytes += Math.max(0, before - directoryBytes(dir))
        } catch (error) {
          console.warn(`[denia] 文件历史迁移失败 ${sessionId}:`, errorMessage(error))
        }
        const yielded = Promise.withResolvers<void>()
        setImmediate(yielded.resolve)
        await yielded.promise
      }
      if (migrated > 0) {
        console.log(
          `[denia] 文件历史迁移: ${migrated} 个会话, 释放 ${formatBytes(migratedBytes)}`,
        )
      }
      this.versions.clearCache()
    } catch (error) {
      console.warn('[denia] 文件历史维护失败:', errorMessage(error))
    } finally {
      this.maintaining = false
    }
  }

  private dirFor(sessionId: string): string {
    // Session ids come from routes and from directory scans; never let one
    // name escape the history root.
    return path.join(this.root, assertSafeName(sessionId))
  }

  private snapshotsFile(sessionId: string): string {
    return path.join(this.dirFor(sessionId), INDEX_FILE)
  }

  private sessionDirs(): string[] {
    try {
      return fs
        .readdirSync(this.root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name !== 'blobs' && entry.name !== 'deltas')
        .map((entry) => entry.name)
    } catch {
      return []
    }
  }

  private getOrCreate(sessionId: string, scope: string | readonly string[]): SessionHistory {
    const roots = normalizeRoots(scope)
    const existing = this.sessions.get(sessionId)
    if (existing) {
      for (const root of roots) {
        if (!existing.roots.includes(root)) existing.roots.push(root)
      }
      return existing
    }

    const parsed = readIndex(this.snapshotsFile(sessionId), roots)
    let session: SessionHistory
    if (parsed.corrupt) {
      session = buildSession(roots, FORMAT_V2, [])
      session.corrupt = true
    } else if (parsed.format === 1) {
      session = buildSession(roots, 1, parsed.snapshots)
      try {
        this.migrateV1(sessionId, session)
      } catch (error) {
        console.warn(`[denia] 文件历史迁移失败 ${sessionId}:`, errorMessage(error))
      }
    } else {
      session = buildSession(roots, FORMAT_V2, parsed.snapshots)
    }
    this.sessions.set(sessionId, session)
    return session
  }

  private trackBeforeWrite(
    sessionId: string,
    scope: string | readonly string[],
    file: string,
  ): void {
    const session = this.getOrCreate(sessionId, scope)
    if (session.corrupt) throw new Error('文件历史索引损坏')
    const key = path.normalize(path.resolve(file))
    const last = session.snapshots[session.snapshots.length - 1]
    // No checkpoint will ever reference this write: a child/injected session
    // has no user messages, and a fresh session has not been pinned yet.
    if (last === undefined) return
    // The first write of a user turn already pinned the pre-turn bytes. Later
    // writes in the same turn would create full copies no checkpoint can use.
    if (last.files[key] !== undefined) return

    const previous = session.current.get(key)
    const version =
      session.format === 2
        ? this.captureVersion(file, previous)
        : captureCurrentV1(this.dirFor(sessionId), key, previous)
    session.tracked.add(key)
    session.current.set(key, version)
    last.files[key] = version
    try {
      this.persist(sessionId, session)
    } catch (error) {
      delete last.files[key]
      if (previous === undefined) session.current.delete(key)
      else session.current.set(key, previous)
      session.tracked.delete(key)
      throw error
    }
  }

  /**
   * Called right after a user message is appended: pin the on-disk state of
   * every tracked file to that message's seq.
   */
  snapshot(sessionId: string, scope: string | readonly string[], messageSeq: number): void {
    const session = this.getOrCreate(sessionId, scope)
    if (session.corrupt) throw new Error('文件历史索引损坏')
    const files: Record<string, FileVersion> = {}
    for (const key of [...session.current.keys()]) {
      const previous = session.current.get(key)
      const version =
        session.format === 2
          ? this.captureVersion(key, previous)
          : captureCurrentV1(this.dirFor(sessionId), key, previous)
      session.current.set(key, version)
      files[key] = version
    }
    session.snapshots.push({ message_seq: messageSeq, time: Date.now(), files })
    this.persist(sessionId, session)
  }

  /** Files that a rewind to `messageSeq` would change. */
  diff(sessionId: string, scope: string | readonly string[], messageSeq: number): FileDiffEntry[] {
    const session = this.getOrCreate(sessionId, scope)
    if (session.corrupt) throw new Error('文件历史索引损坏')
    const targetIndex = this.targetIndex(session, messageSeq)
    if (targetIndex < 0) return []
    const target = session.snapshots[targetIndex]!
    const planned =
      session.format === 2
        ? planChangesV2(session, target)
        : planChangesV1(this.dirFor(sessionId), session, target)
    const entries: FileDiffEntry[] = []
    for (const item of planned) {
      if (item.action === null) continue
      const display = displayPath(session.roots, item.file)
      entries.push({
        path: display.path,
        ...(session.roots.length > 1 && display.root ? { root: display.root } : {}),
        action: item.action,
      })
    }
    return entries
  }

  /** Restore files to the checkpoint state and drop later snapshots. */
  rewind(sessionId: string, scope: string | readonly string[], messageSeq: number): string[] {
    const session = this.getOrCreate(sessionId, scope)
    if (session.corrupt) throw new Error('文件历史索引损坏')
    const targetIndex = this.targetIndex(session, messageSeq)
    if (targetIndex < 0) {
      // A checkpoint without a snapshot (e.g. a steering message appended
      // mid-turn) can still truncate the conversation; files are left alone
      // because there is no state to restore. Drop snapshots of the removed
      // branch so a later checkpoint cannot pick up their versions.
      const kept = session.snapshots.filter((snapshot) => snapshot.message_seq <= messageSeq)
      if (kept.length !== session.snapshots.length) {
        session.snapshots = kept
        this.persist(sessionId, session)
      }
      this.scheduleSweep()
      return []
    }
    const target = session.snapshots[targetIndex]!
    const changed =
      session.format === 2
        ? this.rewindV2(sessionId, session, targetIndex, target)
        : this.rewindV1(sessionId, session, targetIndex, target)
    this.scheduleSweep()
    return changed
  }

  private rewindV2(
    sessionId: string,
    session: SessionHistory,
    targetIndex: number,
    target: FileSnapshot,
  ): string[] {
    const planned = planChangesV2(session, target)
    // Validate every chain before touching the project: a missing blob must
    // produce an explicit error, not a half-restored tree.
    for (const item of planned) {
      if (item.action === 'restore' && item.version.backup !== null) {
        this.versions.ensureReadable(item.version.backup)
      }
    }

    const staged: { item: PlannedChange; temp: string }[] = []
    try {
      for (const item of planned) {
        if (item.action !== 'restore' || item.version.backup === null) continue
        const data = this.versions.read(item.version.backup)
        const directory = path.dirname(item.file)
        fs.mkdirSync(directory, { recursive: true })
        const base = path.basename(item.file)
        for (const name of fs.readdirSync(directory)) {
          if (!name.startsWith(`${base}.denia-rewind-`) || !name.endsWith('.tmp')) continue
          try {
            fs.rmSync(path.join(directory, name), { force: true })
          } catch {
            // best effort
          }
        }
        const temp = `${item.file}.denia-rewind-${randomUUID()}.tmp`
        fs.writeFileSync(temp, data)
        staged.push({ item, temp })
      }
    } catch (error) {
      for (const entry of staged) {
        try {
          fs.rmSync(entry.temp, { force: true })
        } catch {
          // best effort
        }
      }
      throw error
    }

    try {
      for (const entry of staged) {
        fs.renameSync(entry.temp, entry.item.file)
        if (entry.item.version.mode !== undefined) {
          try {
            fs.chmodSync(entry.item.file, entry.item.version.mode)
          } catch {
            // Windows may reject POSIX bits; the content is already correct.
          }
        }
      }
    } catch (error) {
      for (const entry of staged) {
        try {
          fs.rmSync(entry.temp, { force: true })
        } catch {
          // best effort
        }
      }
      throw error
    }

    const changed: string[] = []
    for (const item of planned) {
      const display = displayPath(session.roots, item.file)
      if (item.action === 'restore') {
        changed.push(display.path)
      } else if (item.action === 'delete') {
        fs.rmSync(item.file, { force: true })
        changed.push(display.path)
      }
    }

    session.snapshots.length = targetIndex + 1
    session.current = new Map(planned.map((item) => [item.key, item.version]))
    session.tracked = new Set(planned.map((item) => item.key))
    this.persist(sessionId, session)
    return changed
  }

  private rewindV1(
    sessionId: string,
    session: SessionHistory,
    targetIndex: number,
    target: FileSnapshot,
  ): string[] {
    const dir = this.dirFor(sessionId)
    const planned = planChangesV1(dir, session, target)
    const changed: string[] = []
    // Fail before touching anything when a backup vanished: a half-restored
    // project is worse than an explicit error the user can retry after the
    // host rebuilds its history.
    for (const item of planned) {
      if (item.action !== 'restore') continue
      const backup = path.join(dir, item.version.backup!)
      if (!fs.existsSync(backup)) {
        throw new Error(`文件备份缺失: ${displayPath(session.roots, item.file).path}`)
      }
    }
    for (const item of planned) {
      const display = displayPath(session.roots, item.file)
      if (item.action === 'restore') {
        const backup = path.join(dir, item.version.backup!)
        fs.mkdirSync(path.dirname(item.file), { recursive: true })
        fs.copyFileSync(backup, item.file)
        changed.push(display.path)
      } else if (item.action === 'delete') {
        fs.rmSync(item.file)
        changed.push(display.path)
      }
    }
    // Keep the target snapshot and everything before it; the rest of the
    // branch no longer exists in the session log.
    session.snapshots.length = targetIndex + 1
    // The next user message starts from the restored state. Files resolved
    // through their oldest version are carried over so they stay tracked.
    session.current = new Map(planned.map((item) => [item.key, item.version]))
    session.tracked = new Set(planned.map((item) => item.key))
    this.persist(sessionId, session)
    return changed
  }

  private targetIndex(session: SessionHistory, messageSeq: number): number {
    for (let index = session.snapshots.length - 1; index >= 0; index -= 1) {
      if (session.snapshots[index]!.message_seq === messageSeq) return index
    }
    return -1
  }

  private captureVersion(file: string, current: FileVersion | undefined): FileVersion {
    const stat = statOf(file)
    if (stat?.isFile() === true) {
      if (
        current !== undefined &&
        current.backup !== null &&
        current.size === stat.size &&
        current.mtime === stat.mtimeMs &&
        current.ctime === stat.ctimeMs
      ) {
        return current
      }
      const raw = fs.readFileSync(file)
      const sha = sha256(raw)
      if (current !== undefined && current.backup === sha) {
        return {
          ...current,
          size: stat.size,
          mtime: stat.mtimeMs,
          ctime: stat.ctimeMs,
          mode: stat.mode,
        }
      }
      const version = (current?.version ?? 0) + 1
      const ref = this.versions.writeVersion(raw, current?.backup ?? null, version)
      return {
        backup: ref,
        version,
        size: stat.size,
        mtime: stat.mtimeMs,
        ctime: stat.ctimeMs,
        mode: stat.mode,
      }
    }
    if (current === undefined) return { backup: null, version: 1 }
    if (current.backup === null) return current
    return { backup: null, version: current.version + 1 }
  }

  private persist(sessionId: string, session: SessionHistory): void {
    this.writeIndex(sessionId, session.format, session.snapshots)
  }

  private writeIndex(sessionId: string, format: 1 | 2, snapshots: FileSnapshot[]): void {
    const dir = this.dirFor(sessionId)
    fs.mkdirSync(dir, { recursive: true })
    const payload =
      format === 2
        ? JSON.stringify({ format: FORMAT_V2, snapshots })
        : JSON.stringify(snapshots)
    writeFileAtomic(this.snapshotsFile(sessionId), Buffer.from(payload, 'utf8'))
  }

  /**
   * Pack a v1 session into v2. Full copies are read once, deduplicated through
   * the global store, and only removed after the new index is durable.
   */
  private migrateV1(sessionId: string, session: SessionHistory): void {
    if (session.format !== 1 || session.corrupt) return
    const dir = this.dirFor(sessionId)
    const original = session.snapshots
    const chains = new Map<string, { version: number; backup: string | null }[]>()
    for (const snapshot of original) {
      for (const [key, value] of Object.entries(snapshot.files)) {
        let list = chains.get(key)
        if (list === undefined) {
          list = []
          chains.set(key, list)
        }
        list.push({ version: value.version, backup: value.backup })
      }
    }

    const refByBackup = new Map<string, string>()
    const sizes = new Map<string, number>()
    for (const list of chains.values()) {
      list.sort((left, right) => left.version - right.version)
      let parent: string | null = null
      for (const item of list) {
        if (item.backup === null) {
          parent = null
          continue
        }
        const existing = refByBackup.get(item.backup)
        if (existing !== undefined) {
          parent = existing
          continue
        }
        const backupPath = path.join(dir, item.backup)
        if (!fs.existsSync(backupPath)) {
          throw new Error(`文件备份缺失: ${item.backup}`)
        }
        const raw = fs.readFileSync(backupPath)
        const ref = this.versions.writeVersion(raw, parent, item.version)
        refByBackup.set(item.backup, ref)
        sizes.set(item.backup, raw.length)
        parent = ref
      }
    }

    // Verify every frame before replacing the index or deleting the source.
    for (const ref of new Set(refByBackup.values())) this.versions.read(ref)

    const converted: FileSnapshot[] = original.map((snapshot) => {
      const files: Record<string, FileVersion> = {}
      for (const [key, value] of Object.entries(snapshot.files)) {
        if (value.backup === null) {
          files[key] = { backup: null, version: value.version }
          continue
        }
        const ref = refByBackup.get(value.backup)
        if (ref === undefined) throw new Error(`文件备份缺失: ${value.backup}`)
        files[key] = {
          backup: ref,
          version: value.version,
          size: sizes.get(value.backup),
        }
      }
      return { message_seq: snapshot.message_seq, time: snapshot.time, files }
    })

    // Keep the old full copies until the new index is durable, then drop them.
    this.writeIndex(sessionId, FORMAT_V2, converted)

    session.format = FORMAT_V2
    session.snapshots = converted
    session.tracked = new Set(
      converted.flatMap((snapshot) => Object.keys(snapshot.files)),
    )
    session.current = new Map(
      Object.entries(converted[converted.length - 1]?.files ?? {}),
    )

    // The v2 index is durable; the old full copies are now dead weight.
    for (const backup of refByBackup.keys()) {
      try {
        fs.rmSync(path.join(dir, backup), { force: true })
      } catch {
        // A locked file is retried by the next sweep.
      }
    }
  }

  private markSessionRefs(
    session: SessionHistory,
    marked: Set<string>,
    unsafe: () => void,
  ): void {
    if (session.format !== 2) return
    for (const snapshot of session.snapshots) {
      for (const version of Object.values(snapshot.files)) {
        if (version.backup !== null) this.markRef(version.backup, marked, unsafe)
      }
    }
    for (const version of session.current.values()) {
      if (version.backup !== null) this.markRef(version.backup, marked, unsafe)
    }
  }

  private markSnapshots(
    snapshots: readonly FileSnapshot[],
    marked: Set<string>,
    unsafe: () => void,
  ): void {
    for (const snapshot of snapshots) {
      for (const version of Object.values(snapshot.files)) {
        if (version.backup !== null) this.markRef(version.backup, marked, unsafe)
      }
    }
  }

  private markRef(ref: string, marked: Set<string>, unsafe: () => void): void {
    if (marked.has(ref)) return
    marked.add(ref)
    if (this.versions.hasDelta(ref)) {
      const parent = this.versions.parentOf(ref)
      if (parent === null) {
        unsafe()
        return
      }
      this.markRef(parent, marked, unsafe)
    }
  }

  private scheduleSweep(delayMs = 2_000): void {
    if (this.sweepTimer !== null) return
    this.sweepTimer = setTimeout(() => {
      this.sweepTimer = null
      try {
        this.sweep()
      } catch (error) {
        console.warn('[denia] 文件历史回收失败:', errorMessage(error))
      }
    }, Math.max(0, delayMs))
    this.sweepTimer.unref()
  }
}

interface PlannedChange {
  key: string
  file: string
  version: FileVersion
  action: 'restore' | 'delete' | null
}

/** Resolve what every known file should look like at `target` (v1). */
function planChangesV1(
  dir: string,
  session: SessionHistory,
  target: FileSnapshot,
): PlannedChange[] {
  const keys = new Set<string>(session.tracked)
  for (const key of Object.keys(target.files)) keys.add(key)
  const planned: PlannedChange[] = []
  for (const key of keys) {
    // A checkpoint from before the file's first tracked edit has no entry.
    // Fall back to the oldest captured state instead of assuming "missing",
    // so a pre-existing file is restored rather than deleted.
    const version = target.files[key] ?? oldestVersion(session, key)
    if (!version) continue
    const file = path.normalize(key)
    const stat = statOf(file)
    let action: PlannedChange['action'] = null
    if (version.backup !== null) {
      // Only regular files are overwritten: a path that became a directory
      // (or a dangling symlink target) is left untouched instead of failing
      // the whole rewind halfway through.
      if (stat === null) action = 'restore'
      else if (stat.isFile() && !filesEqual(file, path.join(dir, version.backup))) {
        action = 'restore'
      }
    } else if (stat?.isFile()) {
      action = 'delete'
    }
    planned.push({ key, file, version, action })
  }
  return planned
}

/** Resolve what every known file should look like at `target` (v2). */
function planChangesV2(session: SessionHistory, target: FileSnapshot): PlannedChange[] {
  const keys = new Set<string>(session.tracked)
  for (const key of Object.keys(target.files)) keys.add(key)
  const planned: PlannedChange[] = []
  for (const key of keys) {
    const version = target.files[key] ?? oldestVersion(session, key)
    if (!version) continue
    const file = path.normalize(key)
    const stat = statOf(file)
    let action: PlannedChange['action'] = null
    if (version.backup !== null) {
      if (stat === null) {
        action = 'restore'
      } else if (!stat.isFile()) {
        action = null
      } else if (version.size !== undefined && stat.size !== version.size) {
        action = 'restore'
      } else {
        let same = false
        try {
          same = sha256(fs.readFileSync(file)) === version.backup
        } catch {
          // An unreadable file is treated as changed; the restore will report a
          // real error instead of silently skipping it.
        }
        if (!same) action = 'restore'
      }
    } else if (stat?.isFile()) {
      action = 'delete'
    }
    planned.push({ key, file, version, action })
  }
  return planned
}

function oldestVersion(session: SessionHistory, key: string): FileVersion | undefined {
  for (const snapshot of session.snapshots) {
    const version = snapshot.files[key]
    if (version) return version
  }
  return undefined
}

function normalizeRoots(scope: string | readonly string[]): string[] {
  const list = typeof scope === 'string' ? [scope] : [...scope]
  const roots = list
    .filter((root) => root.trim() !== '')
    .map((root) => path.resolve(root))
  return roots.length > 0 ? [...new Set(roots)] : [process.cwd()]
}

/** Relative display path plus the root that owns it (deepest match). */
function displayPath(roots: readonly string[], file: string): { path: string; root: string | null } {
  let best: { root: string; relative: string } | null = null
  for (const root of roots) {
    const relative = path.relative(root, file)
    if (relative === '' || path.isAbsolute(relative)) continue
    if (relative === '..' || relative.startsWith('..' + path.sep)) continue
    if (!best || root.length > best.root.length) best = { root, relative }
  }
  if (!best) return { path: file.split(path.sep).join('/'), root: null }
  return {
    path: best.relative.split(path.sep).join('/'),
    root: best.root,
  }
}

function statOf(file: string): fs.Stats | null {
  try {
    return fs.statSync(file)
  } catch {
    return null
  }
}

function filesEqual(a: string, b: string): boolean {
  try {
    return fs.readFileSync(a).equals(fs.readFileSync(b))
  } catch {
    return false
  }
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function compressFull(raw: Buffer): { data: Buffer; ext: FullExt } {
  if (zstdCompress !== null) {
    const level = raw.length > LARGE_VERSION_BYTES ? ZSTD_LARGE_LEVEL : ZSTD_LEVEL
    return {
      data: zstdCompress(raw, {
        params: { [zlib.constants.ZSTD_c_compressionLevel]: level },
      }),
      ext: '.zst',
    }
  }
  return { data: zlib.deflateSync(raw, { level: 9 }), ext: '.zz' }
}

/**
 * Legacy v1 capture: a full copy next to the index. Only used when migration
 * fails; new writes always use the content store.
 */
function captureCurrentV1(
  dir: string,
  file: string,
  current: FileVersion | undefined,
): FileVersion {
  if (statOf(file)?.isFile() === true) {
    if (current?.backup) {
      const backup = path.join(dir, current.backup)
      if (filesEqual(file, backup)) return current
    }
    const next = (current?.version ?? 0) + 1
    const name = `${next}-${randomUUID()}`
    fs.mkdirSync(dir, { recursive: true })
    fs.copyFileSync(file, path.join(dir, name))
    return { backup: name, version: next }
  }
  if (!current) return { backup: null, version: 1 }
  if (current.backup === null) return current
  return { backup: null, version: current.version + 1 }
}

function buildSession(
  roots: string[],
  format: 1 | 2,
  snapshots: FileSnapshot[],
): SessionHistory {
  const tracked = new Set<string>()
  const current = new Map<string, FileVersion>()
  for (const snapshot of snapshots) {
    for (const [key, version] of Object.entries(snapshot.files)) {
      tracked.add(key)
      current.set(key, version)
    }
  }
  return { roots, format, corrupt: false, tracked, current, snapshots }
}

function readIndex(file: string, roots: readonly string[]): ParsedIndex {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { format: 0, snapshots: [], corrupt: false }
    }
    return { format: 0, snapshots: [], corrupt: true }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return { format: 0, snapshots: [], corrupt: true }
  }
  if (Array.isArray(parsed)) {
    const snapshots = parseSnapshots(parsed, roots)
    return snapshots === null
      ? { format: 0, snapshots: [], corrupt: true }
      : { format: 1, snapshots, corrupt: false }
  }
  if (isRecord(parsed) && parsed.format === FORMAT_V2 && Array.isArray(parsed.snapshots)) {
    const snapshots = parseSnapshots(parsed.snapshots, roots)
    return snapshots === null
      ? { format: 0, snapshots: [], corrupt: true }
      : { format: 2, snapshots, corrupt: false }
  }
  return { format: 0, snapshots: [], corrupt: true }
}

function parseSnapshots(items: readonly unknown[], roots: readonly string[]): FileSnapshot[] | null {
  const primary = roots[0] ?? process.cwd()
  const snapshots: FileSnapshot[] = []
  for (const item of items) {
    if (!isRecord(item)) return null
    if (typeof item.message_seq !== 'number') return null
    if (!isRecord(item.files)) return null
    const files: Record<string, FileVersion> = {}
    for (const [rawKey, value] of Object.entries(item.files)) {
      if (!isRecord(value)) return null
      const backup =
        value.backup === null || value.backup === undefined
          ? null
          : typeof value.backup === 'string'
            ? value.backup
            : null
      if (value.backup !== null && value.backup !== undefined && typeof value.backup !== 'string') {
        return null
      }
      const version = typeof value.version === 'number' ? value.version : 0
      const key = path.isAbsolute(rawKey) ? path.normalize(rawKey) : path.resolve(primary, rawKey)
      const parsed: FileVersion = { backup, version }
      if (typeof value.size === 'number') parsed.size = value.size
      if (typeof value.mtime === 'number') parsed.mtime = value.mtime
      if (typeof value.ctime === 'number') parsed.ctime = value.ctime
      if (typeof value.mode === 'number') parsed.mode = value.mode
      files[key] = parsed
    }
    snapshots.push({
      message_seq: item.message_seq,
      time: typeof item.time === 'number' ? item.time : 0,
      files,
    })
  }
  return snapshots
}

function writeFileAtomic(file: string, data: Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  fs.writeFileSync(temporary, data)
  fs.renameSync(temporary, file)
}

function walkFiles(dir: string, visit: (file: string) => void): void {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, visit)
    else if (entry.isFile()) visit(full)
  }
}

function readDirFiles(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

function directoryBytes(dir: string): number {
  let total = 0
  walkFiles(dir, (file) => {
    total += sizeOf(file)
  })
  return total
}

function sizeOf(file: string): number {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

function mtimeOf(file: string): number {
  try {
    return fs.statSync(file).mtimeMs
  } catch {
    return 0
  }
}

/** First line of a session log; avoids reading a multi-megabyte event file. */
function readSessionCwd(home: string, sessionId: string): string | null {
  let file: string
  try {
    file = safeJoin(home, 'sessions', sessionId, 'session.jsonl')
  } catch {
    return null
  }
  let fd: number | null = null
  try {
    fd = fs.openSync(file, 'r')
    const buffer = Buffer.alloc(64 * 1024)
    const read = fs.readSync(fd, buffer, 0, buffer.length, 0)
    const text = buffer.subarray(0, read).toString('utf8')
    const newline = text.indexOf('\n')
    const line = newline >= 0 ? text.slice(0, newline) : text
    const header = JSON.parse(line) as unknown
    if (isRecord(header) && typeof header.cwd === 'string') return header.cwd
    return null
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore
      }
    }
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}


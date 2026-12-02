import fs from 'node:fs'
import path from 'node:path'

/**
 * The documents `loadConfig` reads, in precedence order: config.json wins,
 * settings.yaml and .credentials.yaml are its fallback/secret sources.
 */
const WATCHED_FILES: Record<string, true> = {
  'config.json': true,
  'settings.yaml': true,
  '.credentials.yaml': true,
}
const WATCHED_NAMES = Object.keys(WATCHED_FILES)

export interface ConfigWatcher {
  /** Stop the OS watcher and drop any pending reload. */
  dispose(): void
  /**
   * Record the current files as already applied. API-driven saves reload the
   * config themselves; this keeps their own watcher event from doing it twice.
   */
  markHandled(): void
}

/**
 * A cheap identity for the three documents: mtime, size and inode. The inode
 * catches atomic saves that restore mtime/size; a content change padding all
 * of them is pathological and would still be caught by the next real event.
 */
function fileStamps(home: string): string {
  const parts: string[] = []
  for (const name of WATCHED_NAMES) {
    const stat = fs.statSync(path.join(home, name), { throwIfNoEntry: false })
    parts.push(stat ? `${stat.mtimeMs}:${stat.size}:${stat.ino}` : '')
  }
  return parts.join('|')
}

/**
 * Watch the Denia home for edits to the local config documents.
 *
 * Cost profile: one non-recursive OS watch for the whole home (inotify /
 * ReadDirectoryChangesW, no polling), a name lookup for every direct child
 * event, and only a debounced stat triple for the three relevant files. JSON
 * and YAML parsing happens only when those stats actually moved, so unrelated
 * home activity (projects.json, skills, terminals…) costs a single map miss.
 *
 * The directory is watched rather than the files themselves: editors replace
 * the inode (write temp file + rename), which silently orphans a per-file
 * watcher. Watching is best-effort — failures degrade to "no hot reload".
 */
export function watchConfigDocuments(
  home: string,
  onChange: () => void,
  debounceMs = 150,
): ConfigWatcher {
  let handled = fileStamps(home)
  let timer: NodeJS.Timeout | undefined
  let watcher: fs.FSWatcher
  try {
    watcher = fs.watch(home, { persistent: false }, (_event, filename) => {
      if (filename !== null && WATCHED_FILES[filename] !== true) return
      clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        const current = fileStamps(home)
        // Duplicate events, or our own settings save: nothing new to parse.
        if (current === handled) return
        handled = current
        try {
          onChange()
        } catch (error) {
          console.warn('[denia] config reload failed:', error)
        }
      }, debounceMs)
      timer.unref?.()
    })
  } catch {
    return { dispose: () => {}, markHandled: () => {} }
  }
  watcher.on('error', () => {
    clearTimeout(timer)
    timer = undefined
    watcher.close()
  })
  return {
    dispose() {
      clearTimeout(timer)
      timer = undefined
      watcher.close()
    },
    markHandled() {
      handled = fileStamps(home)
    },
  }
}

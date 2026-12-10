// Shared path containment helpers.
//
// The host receives path fragments from HTTP routes, session ids and settings
// keys. Every one of them is Windows-reachable, so `path.resolve` alone is not
// enough: a decoded `..\..\victim` never contains `/`, drive-relative names
// (`C:foo`) resolve outside the root, and `startsWith(root)` accepts siblings
// such as `D:\project-evil` for a root of `D:\project`. These helpers are the
// single place that answers "is this still inside?".

import fs from 'node:fs'
import path from 'node:path'

/** A rejected path/identifier; HTTP callers turn it into 400/404. */
export class UnsafePathError extends Error {
  readonly status: number
  readonly code: string

  constructor(message: string, status = 400, code = 'path/unsafe') {
    super(message)
    this.name = 'UnsafePathError'
    this.status = status
    this.code = code
  }
}

const WINDOWS_DRIVE = /^[A-Za-z]:/
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Session ids are randomUUID() values; everything else is not a session. */
export function isValidSessionId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value)
}

export function assertValidSessionId(value: unknown): string {
  if (!isValidSessionId(value)) throw new UnsafePathError('会话 ID 非法', 400, 'session/invalid-id')
  return value
}

/**
 * True when `target` is `root` or a descendant. Uses `path.relative`, so a
 * sibling whose name merely shares the root prefix is rejected.
 */
export function inside(root: string, target: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(target))
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  )
}

/** A single path segment: no separators, no traversal, no drive/UNC. */
export function assertSafeName(value: unknown): string {
  if (typeof value !== 'string' || value === '') {
    throw new UnsafePathError('路径片段不能为空')
  }
  if (
    value === '.' ||
    value === '..' ||
    value.includes('\u0000') ||
    value.includes('/') ||
    value.includes('\\') ||
    WINDOWS_DRIVE.test(value)
  ) {
    throw new UnsafePathError('路径片段包含非法字符')
  }
  return value
}

/**
 * Validate a relative path expressed with `/` separators. Backslashes are
 * rejected on every platform: on Windows they are separators (the decoded
 * `..\..\victim` bypass), and on POSIX rejecting them keeps behaviour uniform.
 */
export function assertSafeRelativePath(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new UnsafePathError('路径必须是字符串')
  if (value === '') return ''
  if (
    value.includes('\u0000') ||
    value.includes('\\') ||
    value.startsWith('/') ||
    WINDOWS_DRIVE.test(value) ||
    path.win32.isAbsolute(value)
  ) {
    throw new UnsafePathError('路径越出允许的目录')
  }
  for (const segment of value.split('/')) {
    if (segment === '') continue
    if (segment === '.' || segment === '..') {
      throw new UnsafePathError('路径越出允许的目录')
    }
  }
  return value
}

/** Resolve `relative` under `root`, rejecting traversal and absolute paths. */
export function safeResolve(root: string, relative: unknown = ''): string {
  const base = path.resolve(root)
  const cleaned = assertSafeRelativePath(relative)
  const target = cleaned === ''
    ? base
    : path.resolve(base, ...cleaned.split('/').filter(Boolean))
  if (!inside(base, target)) throw new UnsafePathError('路径越出允许的目录')
  return target
}

/** Join single-segment pieces under `root`; each piece is validated alone. */
export function safeJoin(root: string, ...segments: string[]): string {
  const relative = segments.map((segment) => assertSafeName(segment)).join('/')
  return safeResolve(root, relative)
}

/**
 * Containment check through `realpath`, so a symlink inside the root cannot
 * hand out bytes from outside it. Both paths must exist.
 */
export function assertRealInside(root: string, target: string): string {
  const realRoot = fs.realpathSync(path.resolve(root))
  const realTarget = fs.realpathSync(path.resolve(target))
  if (!inside(realRoot, realTarget)) {
    throw new UnsafePathError('路径经符号链接越出允许的目录')
  }
  return realTarget
}

/** `safeResolve` + `realpath` containment for a path that is expected to exist. */
export function safeResolveReal(root: string, relative: unknown = ''): string {
  return assertRealInside(root, safeResolve(root, relative))
}

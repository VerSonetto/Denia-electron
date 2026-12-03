import fs from 'node:fs'
import path from 'node:path'
import { isRecord } from '../core/util.ts'
import lanternSnail from '../../builtin-skills/desktop-pet-creator/assets/lantern-snail.json' with { type: 'json' }

export type UserPetId = `user:${string}`
export interface UserPetSummary { id: UserPetId; name: string; style: 'smooth' | 'pixel' }
export interface PetArt extends Omit<UserPetSummary, 'id'> { id: UserPetId | 'lantern-snail'; images: { idle: string; happy: string; asleep: string } }

const MAX_FILE_BYTES = 128 * 1024
const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/
const COLOR = /^(?:#[\da-fA-F]{3}|#[\da-fA-F]{6}|none)$/
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y
const SPACE = /[ \t\r\n]*/y
const ARITY: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 }
const MOODS = ['idle', 'happy', 'asleep'] as const

type Layer = { d: string; fill: string; stroke?: string; strokeWidth?: number; opacity?: number }
type Document = Omit<UserPetSummary, 'id'> & { size: number; body: Layer[]; faces: Record<(typeof MOODS)[number], Layer[]> }

export function isUserPetId(value: unknown): value is UserPetId {
  return typeof value === 'string' && value.startsWith('user:') && SLUG.test(value.slice(5))
}

function validPathData(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[Mm]/.test(value)) return false
  let offset = 0
  function skipSpace(): void {
    SPACE.lastIndex = offset
    SPACE.test(value as string)
    offset = SPACE.lastIndex
  }

  // Each command consumes complete parameter groups. Arc flags are single digits
  // and can run into the following flag or coordinate (e.g. A4 4 0 0112 8).
  let command = ''
  let arity = 0
  let count = 0
  while (offset < value.length) {
    const ch = value[offset]!.toLowerCase()
    if (Object.hasOwn(ARITY, ch)) {
      if (arity && (count === 0 || count % arity !== 0)) return false
      command = ch
      arity = ARITY[ch]!
      count = 0
      offset++
    } else {
      if (!arity) return false
      if (ch === ',') {
        if (!count) return false
        offset++
        skipSpace()
      }
      const parameter = count % arity
      if (command === 'a' && (parameter === 3 || parameter === 4)) {
        if (value[offset] !== '0' && value[offset] !== '1') return false
        offset++
      } else {
        NUMBER.lastIndex = offset
        const token = NUMBER.exec(value)
        if (!token || !Number.isFinite(Number(token[0]))) return false
        if (command === 'a' && parameter < 2 && Number(token[0]) < 0) return false
        offset = NUMBER.lastIndex
      }
      count++
    }
    skipSpace()
  }
  return arity === 0 || (count > 0 && count % arity === 0)
}

function layerList(value: unknown, size: number): value is Layer[] {
  return Array.isArray(value) && value.length <= 256 && value.every((layer) => {
    if (!isRecord(layer)) return false
    if (Object.keys(layer).some((key) => !['d', 'fill', 'stroke', 'strokeWidth', 'opacity'].includes(key))) return false
    return validPathData(layer.d) && typeof layer.fill === 'string' && COLOR.test(layer.fill)
      && (layer.stroke === undefined || (typeof layer.stroke === 'string' && COLOR.test(layer.stroke)))
      && (layer.strokeWidth === undefined || (typeof layer.strokeWidth === 'number' && Number.isFinite(layer.strokeWidth) && layer.strokeWidth > 0 && layer.strokeWidth <= size))
      && (layer.opacity === undefined || (typeof layer.opacity === 'number' && Number.isFinite(layer.opacity) && layer.opacity >= 0 && layer.opacity <= 1))
  })
}

function parseDocument(raw: unknown): Document | null {
  if (!isRecord(raw) || Object.keys(raw).some((key) => !['version', 'name', 'style', 'size', 'body', 'faces'].includes(key))) return null
  const { version, name, style, size, body, faces } = raw
  if (version !== 1 || typeof name !== 'string' || !name.trim() || [...name].length > 48
      || (style !== 'smooth' && style !== 'pixel') || typeof size !== 'number' || !Number.isInteger(size) || size < 16 || size > 512
      || !layerList(body, size) || !isRecord(faces) || Object.keys(faces).length !== 3
      || !MOODS.every((mood) => layerList(faces[mood], size))) return null
  return { name, style, size, body, faces: faces as Document['faces'] }
}

function safeDirectory(home: string): string | null {
  try {
    const root = path.resolve(home)
    const rootStat = fs.lstatSync(root)
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return null
    const dir = path.join(fs.realpathSync.native(root), 'desktop-pets')
    const dirStat = fs.lstatSync(dir)
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return null
    if (fs.realpathSync.native(dir) !== dir) return null
    return dir
  } catch { return null }
}

function readFrom(dir: string, slug: string): Document | null {
  const file = path.join(dir, `${slug}.json`)
  try {
    const before = fs.lstatSync(file, { bigint: true })
    if (!before.isFile() || before.size > MAX_FILE_BYTES) return null
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)
    const fd = fs.openSync(file, flags)
    try {
      const opened = fs.fstatSync(fd, { bigint: true })
      if (!opened.isFile() || opened.size > MAX_FILE_BYTES || fs.realpathSync.native(file) !== file) return null
      // Recheck the name after opening: a parent directory can be replaced even
      // when the final component is opened with O_NOFOLLOW.
      const current = fs.lstatSync(file, { bigint: true })
      if (!current.isFile() || current.dev !== opened.dev || current.ino !== opened.ino
          || opened.dev !== before.dev || opened.ino !== before.ino) return null

      // Bound the actual read even if the file grows after fstat. Never reopen by name.
      const buffer = Buffer.allocUnsafe(Number(opened.size) + 1)
      let used = 0
      while (used < buffer.length) {
        const n = fs.readSync(fd, buffer, used, buffer.length - used, null)
        if (!n) break
        used += n
      }
      if (used !== buffer.length - 1) return null
      const json = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, used))
      return parseDocument(JSON.parse(json))
    } finally {
      fs.closeSync(fd)
    }
  } catch { return null }
}

export function listUserPets(home: string): UserPetSummary[] {
  const dir = safeDirectory(home)
  if (!dir) return []
  let files: string[]
  try { files = fs.readdirSync(dir) } catch { return [] }
  const pets: UserPetSummary[] = []
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    const slug = file.slice(0, -5)
    if (!SLUG.test(slug)) continue
    const pet = readFrom(dir, slug)
    if (pet) pets.push({ id: `user:${slug}`, name: pet.name, style: pet.style })
  }
  return pets.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function paths(layers: Layer[]): string {
  return layers.map(({ d, fill, stroke, strokeWidth, opacity }) => {
    let element = `<path d="${d}" fill="${fill}"`
    if (stroke !== undefined) element += ` stroke="${stroke}"`
    if (strokeWidth !== undefined) element += ` stroke-width="${strokeWidth}"`
    if (opacity !== undefined) element += ` opacity="${opacity}"`
    return element + '/>'
  }).join('')
}

/** The bundled snail and user pets share exactly the same three-pose renderer. */
export function readPetArt(home: string, id: unknown): PetArt | null {
  let pet: Document | null
  if (id === 'lantern-snail') {
    pet = parseDocument(lanternSnail)
    if (!pet) throw new Error('Invalid bundled Lantern Snail artwork')
  } else {
    if (!isUserPetId(id)) return null
    const dir = safeDirectory(home)
    pet = dir ? readFrom(dir, id.slice(5)) : null
    if (!pet) return null
  }
  const attributes = pet.style === 'pixel' ? 'shape-rendering="crispEdges"' : 'stroke-linecap="round" stroke-linejoin="round"'
  const prefix = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${pet.size} ${pet.size}" ${attributes}>${paths(pet.body)}`
  function image(face: Layer[]): string {
    return `data:image/svg+xml;base64,${Buffer.from(prefix + paths(face) + '</svg>').toString('base64')}`
  }
  return {
    id, name: pet.name, style: pet.style,
    images: {
      idle: image(pet.faces.idle),
      happy: image(pet.faces.happy),
      asleep: image(pet.faces.asleep),
    },
  }
}

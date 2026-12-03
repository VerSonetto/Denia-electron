import fs from 'node:fs'
import type { Point, Rectangle } from 'electron'
import { isRecord } from '../core/util.ts'
import type { NoticeMode } from './notices.ts'
import { isUserPetId } from './library.ts'
import type { UserPetId, UserPetSummary } from './library.ts'

export type PetScale = 2 | 3 | 4
export type PetPreset = 'inkling' | 'moontide' | 'lantern-snail' | UserPetId
export interface PetSettings { enabled: boolean; scale: PetScale; notices: NoticeMode; preset: PetPreset; notifySound: boolean }
export interface PetView extends PetSettings { userPets: UserPetSummary[] }
export interface PetPreferences extends PetSettings { position: Point | null }

export function isPetPreset(value: unknown): value is PetPreset {
  return value === 'inkling' || value === 'moontide' || value === 'lantern-snail' || isUserPetId(value)
}

export function isPetScale(value: unknown): value is PetScale {
  return value === 2 || value === 3 || value === 4
}

export function loadPetPreferences(file: string): PetPreferences {
  let raw: unknown
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[desktop-pet] Cannot read preferences:', error)
  }
  const value = isRecord(raw) ? raw : {}
  const p = value.position
  return {
    enabled: value.enabled === true,
    preset: isPetPreset(value.preset) ? value.preset : 'inkling',
    scale: isPetScale(value.scale) ? value.scale : 3,
    notices: value.notices === 'off' ? 'off' : 'bubble',
    notifySound: value.notifySound === true
      || (value.notifySound === undefined && (value.notices === 'sound' || value.notices === 'voice')),
    position: isRecord(p) && typeof p.x === 'number' && Number.isSafeInteger(p.x)
      && typeof p.y === 'number' && Number.isSafeInteger(p.y) ? { x: p.x, y: p.y } : null,
  }
}

export function savePetPreferences(file: string, value: PetPreferences): void {
  const temp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(temp, JSON.stringify(value) + '\n', 'utf8')
  fs.renameSync(temp, file)
}

/** All coordinates are screen DIPs, including negative origins on secondary displays. */
export function petBounds(area: Rectangle, scale: PetScale, position: Point | null): Rectangle {
  const size = 48 * scale
  const right = area.x + area.width - size
  const bottom = area.y + area.height - size
  return {
    x: Math.max(area.x, Math.min(right, position?.x ?? right - 24)),
    y: Math.max(area.y, Math.min(bottom, position?.y ?? bottom - 24)),
    width: size, height: size,
  }
}

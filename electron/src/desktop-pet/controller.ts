import path from 'node:path'
import { app, BrowserWindow, Menu, screen } from 'electron'
import type { IpcMainInvokeEvent, Point } from 'electron'
import { isPetPreset, isPetScale, loadPetPreferences, petBounds, savePetPreferences } from './preferences.ts'
import type { PetPreferences, PetScale, PetView } from './preferences.ts'
import { isUserPetId, listUserPets, readPetArt } from './library.ts'
import type { UserPetSummary } from './library.ts'
import { followPetNotices } from './notices.ts'
import type { SessionStore } from '../session/store.ts'

/** The console controls preferences; the independent local window only owns gestures. */
export function attachDesktopPet(owner: BrowserWindow, home: string, uiUrl: string, page: string, store: SessionStore): void {
  const file = path.join(home, 'desktop-pet.json')
  const consolePage = new URL(uiUrl)
  let prefs = loadPetPreferences(file)
  let userPets: UserPetSummary[] = []
  let artwork = readPetArt(home, prefs.preset)
  if (isUserPetId(prefs.preset) && !artwork) prefs.preset = 'inkling'
  let pet: BrowserWindow | null = null
  let pending: Promise<unknown> = Promise.resolve()

  function settings(): PetView {
    return { enabled: prefs.enabled, scale: prefs.scale, notices: prefs.notices, preset: prefs.preset, notifySound: prefs.notifySound, userPets }
  }

  function persist(next: PetPreferences, nextArt = artwork): void {
    savePetPreferences(file, next)
    const changed = next.enabled !== prefs.enabled || next.scale !== prefs.scale || next.notices !== prefs.notices
      || next.preset !== prefs.preset
    prefs = next
    artwork = nextArt
    if (changed && !owner.isDestroyed()) owner.webContents.send('desktop-pet:changed', settings())
  }

  function bounds(scale: PetScale, position: Point | null) {
    const display = position ? screen.getDisplayNearestPoint(position) : screen.getDisplayMatching(owner.getBounds())
    return petBounds(display.workArea, scale, position)
  }

  // Serialize creation/loading with hide/resize, including changes from the native menu.
  function enqueue(change: () => void | Promise<void>): Promise<PetView> {
    const result = pending.then(async () => { await change(); return settings() })
    pending = result.catch(() => {})
    return result
  }

  function hide(): void {
    if (prefs.enabled) persist({ ...prefs, enabled: false })
    pet?.destroy()
  }

  function hideFromMenu(): void {
    void enqueue(hide).catch((error) => console.error('[desktop-pet] Could not hide:', error))
  }

  async function show(): Promise<void> {
    if (pet || owner.isDestroyed()) return
    const win = new BrowserWindow({
      ...bounds(prefs.scale, prefs.position), title: 'Denia',
      frame: false, thickFrame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      alwaysOnTop: true, skipTaskbar: true, resizable: false, maximizable: false,
      minimizable: false, fullscreenable: false, show: false,
      webPreferences: { preload: path.join(import.meta.dirname, 'pet-preload.cjs'),
        contextIsolation: true, sandbox: true, nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required' },
    })
    pet = win
    win.removeMenu()
    const contents = win.webContents
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event) => event.preventDefault())
    win.on('close', (event) => { event.preventDefault(); hideFromMenu() })
    let stopNotices: (() => void) | undefined
    let active: { token: number; session: string; request?: string } | null = null
    let serial = 0
    win.once('closed', () => { stopNotices?.(); pet = null })
    contents.ipc.on('pet:open-notice', (_event, token: unknown) => {
      if (!active || token !== active.token || prefs.notices === 'off' || owner.isDestroyed()) return
      const target = new URL(consolePage)
      target.hash = 's=' + encodeURIComponent(active.session)
      active = null
      if (owner.isMinimized()) owner.restore()
      owner.show()
      owner.focus()
      void owner.loadURL(target.href).catch((error) => console.warn('[desktop-pet] Cannot open conversation:', error))
    })

    let grab: { offset: Point; moved: boolean } | null = null
    contents.ipc.on('pet:grab', () => {
      const pointer = screen.getCursorScreenPoint()
      const { x, y } = win.getBounds()
      grab = { offset: { x: pointer.x - x, y: pointer.y - y }, moved: false }
    })
    contents.ipc.on('pet:move', () => {
      if (!grab) return
      const pointer = screen.getCursorScreenPoint()
      const p = { x: pointer.x - grab.offset.x, y: pointer.y - grab.offset.y }
      const next = petBounds(screen.getDisplayNearestPoint(pointer).workArea, prefs.scale, p)
      win.setPosition(next.x, next.y)
      grab.moved = true
    })
    contents.ipc.on('pet:release', () => {
      if (grab?.moved) {
        const { x, y } = win.getBounds()
        try { persist({ ...prefs, position: { x, y } }) }
        catch (error) { console.warn('[desktop-pet] Could not save position:', error) }
      }
      grab = null
    })
    contents.ipc.on('pet:menu', () => {
      const zh = app.getLocale().startsWith('zh')
      Menu.buildFromTemplate([
        { label: zh ? '打开 Denia' : 'Open Denia', click: () => {
          if (owner.isMinimized()) owner.restore()
          owner.show()
          owner.focus()
        } },
        { type: 'separator' },
        { label: zh ? '收起桌宠' : 'Hide companion', click: hideFromMenu },
      ]).popup({ window: win })
    })
    try {
      await win.loadFile(page, { query: { preset: prefs.preset } })
      if (win.isDestroyed()) return
      if (artwork) win.webContents.send('pet:preset', artwork)
      win.setBounds(bounds(prefs.scale, prefs.position))
      if (!prefs.enabled) persist({ ...prefs, enabled: true })
      win.showInactive()
      stopNotices = followPetNotices(store, (session, notice, request) => {
        if (!win.isVisible() || prefs.notices === 'off') return
        if (!notice) {
          if (active?.session !== session || (request && request !== active.request)) return
          active = null
          contents.send('pet:notice', null)
          return
        }
        active = { token: ++serial, session, request }
        contents.send('pet:notice', { token: serial, kind: notice })
      })
    } catch (error) {
      if (!win.isDestroyed()) win.destroy()
      throw error
    }
  }

  function requireConsole(event: IpcMainInvokeEvent): void {
    const frame = event.senderFrame
    if (!frame || frame !== owner.webContents.mainFrame) throw new Error('Not the Denia console')
    const url = new URL(frame.url)
    if (url.origin !== consolePage.origin || url.pathname !== consolePage.pathname) throw new Error('Not the Denia console')
  }
  const ipc = owner.webContents.ipc
  ipc.handle('desktop-pet:get', (event) => {
    requireConsole(event)
    return enqueue(() => {
      userPets = listUserPets(home)
      if (!isUserPetId(prefs.preset)) return
      const refreshed = readPetArt(home, prefs.preset)
      if (!refreshed) persist({ ...prefs, preset: 'inkling' }, null)
      else artwork = refreshed
      pet?.webContents.send('pet:preset', refreshed ?? 'inkling')
    })
  })
  ipc.handle('desktop-pet:enable', (event, enabled: unknown) => {
    requireConsole(event)
    if (typeof enabled !== 'boolean') throw new TypeError('Invalid pet visibility')
    return enqueue(enabled ? show : hide)
  })
  ipc.handle('desktop-pet:scale', (event, scale: unknown) => {
    requireConsole(event)
    if (!isPetScale(scale)) throw new TypeError('Invalid pet size')
    return enqueue(() => {
      if (scale === prefs.scale) return
      persist({ ...prefs, scale })
      pet?.setBounds(bounds(scale, prefs.position))
    })
  })
  ipc.handle('desktop-pet:preset', (event, preset: unknown) => {
    requireConsole(event)
    if (!isPetPreset(preset)) throw new TypeError('Invalid pet preset')
    return enqueue(() => {
      if (preset === prefs.preset) return
      const nextArt = readPetArt(home, preset)
      if (isUserPetId(preset) && !nextArt) throw new Error('Pet artwork is missing or invalid')
      persist({ ...prefs, preset }, nextArt)
      pet?.webContents.send('pet:preset', nextArt ?? preset)
    })
  })
  ipc.handle('desktop-pet:preview', (event, preset: unknown) => {
    requireConsole(event)
    if (!isPetPreset(preset)) return null
    if (preset === 'inkling' || preset === 'moontide') return `/desktop-pet/${preset}.svg`
    return readPetArt(home, preset)?.images.idle ?? null
  })
  ipc.handle('desktop-pet:notices', (event, mode: unknown) => {
    requireConsole(event)
    if (mode !== 'off' && mode !== 'bubble') throw new TypeError('Invalid announcement mode')
    return enqueue(() => {
      if (mode === prefs.notices) return
      persist({ ...prefs, notices: mode })
      pet?.webContents.send('pet:notice', null)
    })
  })
  ipc.handle('desktop-notifications:get', (event) => {
    requireConsole(event)
    return { enabled: prefs.notifySound }
  })
  ipc.handle('desktop-notifications:set', (event, enabled: unknown) => {
    requireConsole(event)
    if (typeof enabled !== 'boolean') throw new TypeError('Invalid notification sound')
    return enqueue(() => {
      if (enabled === prefs.notifySound) return
      persist({ ...prefs, notifySound: enabled })
      owner.webContents.send('desktop-notifications:changed', { enabled })
    }).then(() => ({ enabled: prefs.notifySound }))
  })
  const stopSound = followPetNotices(store, (_session, notice) => {
    if (!notice || !prefs.notifySound || owner.isDestroyed()) return
    owner.webContents.send('desktop-notifications:chime', notice)
  })

  function fitDisplay(): void {
    if (!pet || owner.isDestroyed()) return
    const { x, y } = pet.getBounds()
    pet.setBounds(bounds(prefs.scale, { x, y }))
  }
  screen.on('display-removed', fitDisplay)
  screen.on('display-metrics-changed', fitDisplay)
  owner.once('closed', () => {
    screen.off('display-removed', fitDisplay)
    screen.off('display-metrics-changed', fitDisplay)
    pet?.destroy() // Closing Denia must not disable the pet for next launch.
    stopSound()
  })
  if (prefs.enabled) void enqueue(async () => {
    try { await show() } catch (error) { persist({ ...prefs, enabled: false }); throw error }
  }).catch((error) => console.error('[desktop-pet] Could not restore:', error))
}

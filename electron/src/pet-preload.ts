import { contextBridge, ipcRenderer } from 'electron'
import type { PetArt } from './desktop-pet/library.ts'

// The local pet can request gestures, never a position, path, URL or window id.
contextBridge.exposeInMainWorld('deniaPet', {
  beginDrag: () => ipcRenderer.send('pet:grab'),
  drag: () => ipcRenderer.send('pet:move'),
  endDrag: () => ipcRenderer.send('pet:release'),
  showMenu: () => ipcRenderer.send('pet:menu'),
  onPreset: (listener: (preset: 'inkling' | 'moontide' | PetArt) => void) => {
    const receive = (_event: unknown, preset: 'inkling' | 'moontide' | PetArt) => listener(preset)
    ipcRenderer.on('pet:preset', receive)
    return () => ipcRenderer.off('pet:preset', receive)
  },
  onNotice: (listener: (notice: unknown) => void) => {
    const receive = (_event: unknown, notice: unknown) => listener(notice)
    ipcRenderer.on('pet:notice', receive)
    return () => ipcRenderer.off('pet:notice', receive)
  },
  openNotice: (token: number) => ipcRenderer.send('pet:open-notice', token),
})

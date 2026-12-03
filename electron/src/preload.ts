import { contextBridge, ipcRenderer } from 'electron'
import type { PetSettings, PetView } from './desktop-pet/preferences.ts'

/**
 * Main console bridge. Keep IPC channels and Electron events private; the
 * desktop pet has its own preload with no access to these controls.
 */
contextBridge.exposeInMainWorld('deniaDesktop', {
  kind: 'electron',
  pet: {
    getState: () => ipcRenderer.invoke('desktop-pet:get'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('desktop-pet:enable', enabled),
    setScale: (scale: number) => ipcRenderer.invoke('desktop-pet:scale', scale),
    setPreset: (preset: PetSettings['preset']) => ipcRenderer.invoke('desktop-pet:preset', preset),
    preview: (preset: PetSettings['preset']) => ipcRenderer.invoke('desktop-pet:preview', preset),
    setNotices: (mode: PetSettings['notices']) => ipcRenderer.invoke('desktop-pet:notices', mode),
    onChange: (listener: (state: PetView) => void) => {
      const handler = (_event: unknown, state: PetView) => listener(state)
      ipcRenderer.on('desktop-pet:changed', handler)
      return () => ipcRenderer.removeListener('desktop-pet:changed', handler)
    },
  },
  notifications: {
    get: () => ipcRenderer.invoke('desktop-notifications:get'),
    set: (enabled: boolean) => ipcRenderer.invoke('desktop-notifications:set', enabled),
    onChange: (listener: (state: { enabled: boolean }) => void) => {
      const handler = (_event: unknown, state: { enabled: boolean }) => listener(state)
      ipcRenderer.on('desktop-notifications:changed', handler)
      return () => ipcRenderer.removeListener('desktop-notifications:changed', handler)
    },
    onChime: (listener: (kind: string) => void) => {
      const handler = (_event: unknown, kind: string) => listener(kind)
      ipcRenderer.on('desktop-notifications:chime', handler)
      return () => ipcRenderer.removeListener('desktop-notifications:chime', handler)
    },
  },
  window: {
    minimize: () => ipcRenderer.send('desktop-window:minimize'),
    toggleMaximize: () => ipcRenderer.send('desktop-window:toggle-maximize'),
    close: () => ipcRenderer.send('desktop-window:close'),
    isMaximized: () => ipcRenderer.invoke('desktop-window:is-maximized') as Promise<boolean>,
    onMaximizedChange: (listener: (maximized: boolean) => void) => {
      const handler = (_event: unknown, maximized: boolean) => listener(maximized)
      ipcRenderer.on('desktop-window:maximized', handler)
      return () => {
        ipcRenderer.removeListener('desktop-window:maximized', handler)
      }
    },
  },
})
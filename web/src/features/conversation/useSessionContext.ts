import { useEffect, useRef, useState } from 'react'
import * as api from '../../api'
import { attach, ensureFollowing } from '../../sessionStreams'
import { sameBreakdown } from './sessionState'

const CONTEXT_EVENTS = new Set([
  'request-context', 'request-header', 'user-message', 'assistant-message',
  'tool-result', 'args-cleared', 'agent-delivery', 'compaction-summary',
  'permission-selection', 'turn-end',
])

export function useSessionContext(activeId: string | null) {
  const [snapshot, setSnapshot] = useState<{ id: string; data: api.ContextBreakdownResponse } | null>(null)
  const refreshRef = useRef<() => void>(() => {})
  useEffect(() => {
    if (!activeId) return
    const controller = new AbortController()
    let pending = false
    let dirty = false
    let timer: number | undefined
    const refresh = () => {
      if (controller.signal.aborted) return
      dirty = true
      if (pending || timer !== undefined || document.hidden) return
      timer = window.setTimeout(() => {
        timer = undefined
        dirty = false
        pending = true
        void api.contextBreakdown(activeId, controller.signal).then(data => {
          if (!controller.signal.aborted) {
            setSnapshot(previous => previous?.id === activeId && sameBreakdown(previous.data, data)
              ? previous : { id: activeId, data })
          }
        }).catch(() => {}).finally(() => {
          pending = false
          if (dirty) refresh()
        })
      }, 80)
    }
    refreshRef.current = refresh
    const detach = attach(activeId, {
      onSnapshot: refresh,
      onEnvelope: (event) => { if (CONTEXT_EVENTS.has(event.type)) refresh() },
    })
    ensureFollowing(activeId)
    const dropGlobal = api.subscribeEvents(type => {
      if (type === 'settings-updated' || type === 'skills-updated' || type === 'mcp-updated') refresh()
    })
    document.addEventListener('visibilitychange', refresh)
    refresh()
    return () => {
      controller.abort()
      if (timer !== undefined) window.clearTimeout(timer)
      detach()
      dropGlobal()
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [activeId])
  return {
    context: snapshot?.id === activeId ? snapshot.data : null,
    refreshContextBreakdown: () => refreshRef.current(),
  }
}

import type { SessionEvent } from '../core/wire.ts'
import type { SessionStore } from '../session/store.ts'

export type PetNotice = 'done' | 'failed' | 'approval' | 'question'
export type NoticeMode = 'off' | 'bubble'

/** Live only: history, streaming chunks and child agent chatter never become desktop alerts. */
export function followPetNotices(store: SessionStore, notify: (session: string, notice: PetNotice | null, request?: string) => void): () => void {
  function handle(id: string, event: SessionEvent): void {
    let notice: PetNotice | null
    let request: string | undefined
    switch (event.type) {
      case 'turn-end':
        switch (event.reason.kind) {
          case 'completed': notice = 'done'; break
          case 'error': case 'loop-detected': case 'max-tokens': notice = 'failed'; break
          case 'aborted': case 'interrupted': notice = null; break
        }
        break
      case 'approval-asked': notice = 'approval'; request = event.request_id; break
      case 'ask-requested': notice = 'question'; request = event.request_id; break
      case 'approval-decided': case 'ask-resolved': notice = null; request = event.request_id; break
      default: return
    }
    const header = store.header(id)
    if (header && !header.subagent && !header.parent_session) notify(id, notice, request)
  }
  store.events.on('session-event', handle)
  return () => { store.events.off('session-event', handle) }
}

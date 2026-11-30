import { useEffect, useState } from 'react'
import { applyPendingAsk, type AskRequestView } from '../../ask'
import { attach } from '../../sessionStreams'

const EMPTY: readonly AskRequestView[] = []

/** Follow the shared session stream independently of transcript scrolling and folding. */
export function useSessionAsks(sessionId: string | null): readonly AskRequestView[] {
  const [state, setState] = useState<{ id: string; queue: AskRequestView[] } | null>(null)
  useEffect(() => {
    if (!sessionId) {
      setState(null)
      return
    }
    const pending = new Map<string, AskRequestView>()
    const publish = () => setState({ id: sessionId, queue: [...pending.values()] })
    return attach(sessionId, {
      onSnapshot: (_header, events) => {
        pending.clear()
        for (const event of events) applyPendingAsk(pending, event)
        publish()
      },
      onEnvelope: (event) => {
        if (applyPendingAsk(pending, event)) publish()
      },
      onNotFound: () => {
        pending.clear()
        publish()
      },
    })
  }, [sessionId])
  return state?.id === sessionId ? state.queue : EMPTY
}

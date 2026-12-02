import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getSessionPage, type SessionPageResponse } from '../api'
import {
  buildSessionContextQuote, dialogueRole, extractDialogueMessages, utf8Bytes, utf8Prefix,
  type DialogueMessage,
} from '../features/conversation/composerContext'
import { t } from '../i18n'
import { sessionDisplayTitle } from '../sessionDisplay'
import type { TrajectoryQuote } from '../trajectory'
import type { SessionSummary } from '../types'
import './DialogueQuotes.css'

function QuoteDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const label = useId()
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} className="quote-dialog" aria-labelledby={label} aria-modal="true"
      onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose() }}
      onKeyDown={event => event.stopPropagation()}>
      <h2 id={label}>{title}</h2>
      {children}
    </dialog>
  )
}

type QuoteDialogActions = { onSave: (quote: TrajectoryQuote) => void; onClose: () => void }
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

export function QuoteDraftDialog({ quote, onSave, onClose }: QuoteDialogActions & { quote: TrajectoryQuote }) {
  const [title, setTitle] = useState(quote.title)
  const [text, setText] = useState(quote.text)
  const [error, setError] = useState('')
  const size = (utf8Bytes(text) / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' KiB'
  return (
    <QuoteDialog title={t('contextQuoteEdit')} onClose={onClose}>
      <form className="quote-editor" onSubmit={event => {
        event.preventDefault()
        try { onSave({ ...quote, title: title.trim(), text }) }
        catch (error) { setError(messageOf(error)) }
      }}>
        <label>{t('contextQuoteTitle')}<input autoFocus value={title}
          onChange={event => { setTitle(event.target.value); setError('') }} /></label>
        <label className="quote-editor-body">{t('contextQuoteBody')}<textarea value={text}
          onChange={event => { setText(event.target.value); setError('') }} /></label>
        {error && <p className="quote-dialog-error" role="alert">{error}</p>}
        <div className="quote-dialog-footer">
          <span className="quote-dialog-meta">{t('contextQuoteSize', { size })}</span>
          <button type="button" onClick={onClose}>{t('cancel')}</button>
          <button className="quote-dialog-primary" type="submit">{t('contextQuoteSave')}</button>
        </div>
      </form>
    </QuoteDialog>
  )
}

// The initial request is owned by the context menu; the picker owns earlier
// pages. The cursor uses the event window, not the filtered dialogue list.
export function SessionQuotePicker({ session, page, onSave, onClose }: QuoteDialogActions & {
  session: SessionSummary
  page: Pick<SessionPageResponse, 'events' | 'hasMoreBefore'>
}) {
  const [messages, setMessages] = useState(() => extractDialogueMessages(page.events))
  const [before, setBefore] = useState(page.hasMoreBefore ? page.events[0]?.seq : undefined)
  const [selected, setSelected] = useState(() => new Set<number>())
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])
  const needle = query.trim().toLocaleLowerCase()
  const visible = useMemo(() => messages.filter(message => !needle || message.text.toLocaleLowerCase().includes(needle)).reverse(), [messages, needle])

  const loadEarlier = async () => {
    if (before === undefined || request.current) return
    const controller = new AbortController()
    request.current = controller
    setError('')
    setLoading(true)
    try {
      const older = await getSessionPage(session.id, { before, limit: 300 }, controller.signal)
      if (controller.signal.aborted) return
      const next = older.events[0]?.seq
      const additions = extractDialogueMessages(older.events.filter(event => event.seq < before))
      setMessages(previous => [...additions, ...previous])
      setBefore(older.hasMoreBefore && next !== undefined && next < before ? next : undefined)
    } catch (error) {
      if (!controller.signal.aborted) setError(messageOf(error))
    } finally {
      if (!controller.signal.aborted) {
        request.current = null
        setLoading(false)
      }
    }
  }

  const save = () => {
    try {
      onSave(selected.size
        ? buildSessionContextQuote(session, messages.filter(message => selected.has(message.seq)), { kind: 'selected' })
        : buildSessionContextQuote(session, messages, { kind: 'recent', hasMoreBefore: before !== undefined }))
    } catch (error) { setError(messageOf(error)) }
  }

  const toggle = (message: DialogueMessage) => {
    setError('')
    setSelected(previous => {
      const next = new Set(previous)
      if (!next.delete(message.seq)) next.add(message.seq)
      return next
    })
  }

  return (
    <QuoteDialog title={t('contextQuotePicker')} onClose={onClose}>
      <p className="quote-dialog-source" title={sessionDisplayTitle(session)}>{sessionDisplayTitle(session)}</p>
      <p className="quote-dialog-meta">{t('contextQuotePickerHint')}</p>
      <input type="search" autoFocus aria-label={t('contextQuoteSearch')} placeholder={t('contextQuoteSearch')}
        value={query} onChange={event => setQuery(event.target.value)} />
      <div className="quote-picker-list" aria-busy={loading}>
        {visible.map(message => {
          const preview = utf8Prefix(message.text, 600)
          return <label key={message.seq} className="quote-picker-item">
            <input type="checkbox" checked={selected.has(message.seq)} onChange={() => toggle(message)} />
            <span className="quote-picker-summary">
              <strong>{dialogueRole(message.role)} · #{message.seq}</strong>
              <span>{preview}{preview.length < message.text.length && '…'}</span>
            </span>
          </label>
        })}
        {visible.length === 0 && <p className="quote-dialog-meta">{t(needle ? 'contextQuoteNoMatches' : 'contextSessionEmpty')}</p>}
        {before !== undefined && <button type="button" onClick={() => void loadEarlier()} disabled={loading}>
          {t(loading ? 'contextLoading' : 'contextQuoteLoadOlder')}
        </button>}
      </div>
      {error && <p className="quote-dialog-error" role="alert">{error}</p>}
      <div className="quote-dialog-footer">
        <button type="button" onClick={onClose}>{t('cancel')}</button>
        <button className="quote-dialog-primary" type="button" disabled={!messages.length} onClick={save}>
          {selected.size ? t('contextQuoteSelectedAction', { n: selected.size }) : t('contextQuoteRecentAction')}
        </button>
      </div>
    </QuoteDialog>
  )
}

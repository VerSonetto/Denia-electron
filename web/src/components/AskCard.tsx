import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Clock } from '@phosphor-icons/react'
import { ApiError } from '../api'
import type { AskRequestView } from '../ask'
import { t } from '../i18n'
import { MarkdownText } from '../markdown/MarkdownText'
import type { AskAnswer } from '../types'
import { IconArrowLeft, IconArrowRight, IconCheck, IconChevronDown, IconPencil, IconToolAsk } from './icons'
import './AskCard.css'

interface Draft {
  selected: string[]
  custom: string
  customOpen: boolean
  skipped: boolean
}

const emptyDraft = (): Draft => ({ selected: [], custom: '', customOpen: false, skipped: false })
const handled = (draft: Draft) => draft.skipped || draft.selected.length > 0 || draft.custom.trim() !== ''
const isMac = () => typeof navigator !== 'undefined' && /Mac|iPad|iPhone/.test(navigator.platform)

function remainingLabel(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export interface AskCardHandle {
  focus(): void
}

interface AskCardProps {
  request: AskRequestView
  pendingCount: number
  onSettle: (answers: AskAnswer[], cancel: boolean) => Promise<unknown>
  restoreFocus: () => void
}

type Submission = 'idle' | 'sending' | 'syncing' | 'error'

/** An active request has exactly one editor, outside the scrolling transcript. */
export const AskCard = forwardRef<AskCardHandle, AskCardProps>(function AskCard({
  request: { questions, startedAt, timeoutMs }, pendingCount, onSettle, restoreFocus,
}, ref) {
  const id = useId()
  const [expanded, setExpanded] = useState(() => !window.matchMedia?.('(pointer: coarse)').matches)
  const [drafts, setDrafts] = useState(() => questions.map(emptyDraft))
  const [current, setCurrent] = useState(0)
  const [now, setNow] = useState(() => Date.now())
  const [confirming, setConfirming] = useState(false)
  const [submission, setSubmission] = useState<Submission>('idle')
  const submitLock = useRef(false)
  const rootRef = useRef<HTMLElement>(null)
  const toggleRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const customRef = useRef<HTMLTextAreaElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const keepRef = useRef<HTMLButtonElement>(null)
  const focusQuestion = useRef(false)
  const focusCustom = useRef(false)
  const composing = useRef(false)

  const total = questions.length
  const question = questions[current]
  const draft = drafts[current]
  const options = question.options ?? []
  const multi = question.multiSelect === true
  const customVisible = options.length === 0 || draft.customOpen
  const done = drafts.filter(handled).length
  const ready = done === total
  const nextPending = drafts.findIndex((item, index) => index > current && !handled(item))
  const next = nextPending >= 0 ? nextPending : drafts.findIndex((item) => !handled(item))
  const deadline = startedAt + timeoutMs
  const remaining = deadline - now
  const expired = remaining <= 0
  const busy = submission === 'sending' || submission === 'syncing'
  const disabled = expired || busy || confirming
  const primaryDisabled = disabled || (!ready && !handled(draft))
  const mac = isMac()

  useEffect(() => {
    if (expired || submission === 'syncing') return
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [expired, submission])

  useLayoutEffect(() => {
    const root = rootRef.current
    return () => {
      if (root?.contains(document.activeElement)) restoreFocus()
    }
  }, [restoreFocus])

  useLayoutEffect(() => {
    if (!expanded) return
    if (focusQuestion.current) {
      focusQuestion.current = false
      bodyRef.current?.focus({ preventScroll: true })
    }
  }, [current, expanded])

  useLayoutEffect(() => {
    if (customVisible && focusCustom.current) {
      focusCustom.current = false
      customRef.current?.focus()
    }
  }, [customVisible])

  useLayoutEffect(() => {
    if (expanded && confirming) keepRef.current?.focus({ preventScroll: true })
  }, [expanded, confirming])

  useImperativeHandle(ref, () => ({
    focus() {
      if (expanded) {
        if (confirming) keepRef.current?.focus({ preventScroll: true })
        else bodyRef.current?.focus({ preventScroll: true })
      } else {
        focusQuestion.current = true
        setExpanded(true)
      }
    },
  }), [expanded, confirming])

  const update = (fn: (previous: Draft) => Draft) => {
    setDrafts((previous) => previous.map((item, index) => index === current ? fn(item) : item))
  }

  const goTo = (index: number) => {
    if (index < 0 || index >= total || index === current) return
    if (bodyRef.current) bodyRef.current.scrollTop = 0
    composing.current = false
    focusQuestion.current = true
    setCurrent(index)
  }

  const collapse = () => {
    composing.current = false
    setConfirming(false)
    setExpanded(false)
    toggleRef.current?.focus({ preventScroll: true })
  }

  const choose = (label: string) => {
    if (disabled) return
    update((previous) => {
      if (!multi) return { ...emptyDraft(), selected: [label] }
      return {
        ...previous, skipped: false,
        selected: previous.selected.includes(label)
          ? previous.selected.filter((item) => item !== label)
          : [...previous.selected, label],
      }
    })
  }

  const toggleCustom = () => {
    if (disabled) return
    focusCustom.current = !draft.customOpen
    update((previous) => ({
      ...previous,
      selected: multi ? previous.selected : [],
      skipped: false,
      customOpen: !previous.customOpen,
    }))
  }

  const settle = async (cancel: boolean) => {
    if (!cancel && (!ready || Date.now() >= deadline)) return
    if (submitLock.current) return
    submitLock.current = true
    setConfirming(false)
    setSubmission('sending')
    if (rootRef.current?.contains(document.activeElement)) bodyRef.current?.focus({ preventScroll: true })
    const answers = cancel ? [] : questions.map((item, index): AskAnswer => {
      const response = drafts[index]
      if (response.skipped) return { id: item.id, selected: [], skipped: true }
      const custom = response.custom.trim()
      return {
        id: item.id,
        selected: item.multiSelect === true || !custom ? response.selected : [],
        ...(custom ? { custom } : {}),
      }
    })
    try {
      await onSettle(answers, cancel)
      setSubmission('syncing')
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        setSubmission('syncing')
      } else {
        submitLock.current = false
        setSubmission('error')
      }
    }
  }

  const primary = () => {
    if (primaryDisabled) return
    if (ready) void settle(false)
    else goTo(next)
  }

  const keepAnswering = () => {
    setConfirming(false)
    bodyRef.current?.focus({ preventScroll: true })
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!expanded || event.defaultPrevented || composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    const target = event.target as HTMLElement
    const editing = target.matches('input, textarea, select') || target.isContentEditable
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
    const capture = () => {
      event.preventDefault()
      event.stopPropagation()
    }
    if (plain && event.key === 'Escape') {
      capture()
      if (event.repeat) return
      if (editing) {
        const choice = bodyRef.current?.querySelector<HTMLButtonElement>('.ask-custom-toggle')
        ;(choice ?? bodyRef.current)?.focus()
      } else if (confirming) {
        keepAnswering()
      } else {
        collapse()
      }
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === 'Enter') {
      capture()
      if (!event.repeat) primary()
      return
    }
    if (!plain || editing) return
    if (event.key === 'Enter' && event.repeat && target instanceof HTMLButtonElement) {
      capture()
      return
    }
    if (confirming) return
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (total > 1) {
        capture()
        goTo(current + (event.key === 'ArrowLeft' ? -1 : 1))
      }
      return
    }
    if (disabled) return
    const choices = bodyRef.current?.querySelectorAll<HTMLButtonElement>('.ask-choice')
    if (!choices?.length) return
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      capture()
      const index = Array.from(choices).indexOf(target as HTMLButtonElement)
      const step = event.key === 'ArrowUp' ? -1 : 1
      choices[(index < 0 ? (step === 1 ? 0 : choices.length - 1) : index + step + choices.length) % choices.length].focus()
    } else if (/^[1-9]$/.test(event.key)) {
      const choice = choices[Number(event.key) - 1]
      if (!choice) return
      capture()
      if (!event.repeat) {
        choice.focus()
        choice.click()
      }
    }
  }

  const mode = options.length === 0 ? t('askFreeText') : multi ? t('askMulti') : t('askSingle')
  const stepStatus = draft.skipped ? t('askSkipped') : handled(draft) ? t('askAnswered') : t('askPending')
  const timerLabel = submission === 'syncing' ? t('askSyncing')
    : expired ? t('askExpired') : remainingLabel(remaining)

  return (
    <section className="ask-dock" ref={rootRef} aria-label={t('askTitle')} onKeyDown={handleKeyDown}>
      <button type="button" className="ask-dock-toggle" ref={toggleRef}
        aria-expanded={expanded} aria-controls={`${id}-editor`} aria-keyshortcuts="Alt+A"
        title={expanded ? t('askCollapse') : t('askExpand')}
        onClick={() => expanded ? collapse() : setExpanded(true)}>
        <span className="ask-dock-icon"><IconToolAsk size={18} /></span>
        <span className="ask-dock-heading">
          <strong>{t('askTitle')}</strong>
          <span>{expanded
            ? t('askProgress', { done, total }) + (pendingCount > 1 ? ` · ${t('askQueueCount', { count: pendingCount })}` : '')
            : question.question}</span>
        </span>
        <span className={`ask-dock-timer${remaining < 30_000 && !busy ? ' urgent' : ''}`}
          aria-label={expired || submission === 'syncing' ? timerLabel : t('askRemaining', { time: timerLabel })}>
          <Clock size={14} aria-hidden="true" /> {timerLabel}
        </span>
        <kbd className="ask-key ask-entry-key" aria-hidden="true">{mac ? '⌥' : 'Alt'} A</kbd>
        <IconChevronDown className="ask-dock-chevron" size={15} />
      </button>
      <div className="ask-editor" id={`${id}-editor`} hidden={!expanded}>
        {total > 1 && (
          <div className="ask-steps" role="group" aria-label={t('askNavLabel')}>
            {drafts.map((item, index) => (
              <button key={questions[index].id} type="button" className="ask-step"
                data-state={item.skipped ? 'skipped' : handled(item) ? 'answered' : 'pending'}
                aria-current={index === current ? 'step' : undefined}
                aria-label={`${t('askNavJump', { index: index + 1 })}: ${item.skipped ? t('askSkipped') : handled(item) ? t('askAnswered') : t('askPending')}`}
                title={questions[index].header || questions[index].question} disabled={confirming}
                onClick={() => goTo(index)}>
                {index + 1}
                {item.skipped ? <span aria-hidden="true">–</span> : handled(item) ? <IconCheck size={12} /> : null}
              </button>
            ))}
          </div>
        )}
        <div className="ask-editor-body" role="group" aria-labelledby={`${id}-question`} ref={bodyRef} tabIndex={-1}>
          <div className="ask-question-meta">
            {question.header && <span className="ask-question-header">{question.header}</span>}
            <span className="ask-mode">{mode}</span>
            {draft.skipped && <span className="ask-mode">{stepStatus}</span>}
          </div>
          <h3 className="ask-question-title" id={`${id}-question`}>{question.question}</h3>
          {question.detail && (
            <div className="ask-question-detail markdown-body">
              <MarkdownText text={question.detail} labels={{ code: { copyLabel: t('copy'), copiedLabel: t('copied') }, footnotes: t('footnotes') }} />
            </div>
          )}
          {options.length > 0 && (
            <div className="ask-choices" role="group" aria-label={mode}>
              {options.map((option, index) => {
                const selected = draft.selected.includes(option.label)
                return (
                  <button key={option.label} type="button" className="ask-choice" data-multi={multi || undefined}
                    aria-pressed={selected} disabled={disabled}
                    onClick={() => choose(option.label)}>
                    <span className="ask-choice-mark" aria-hidden="true">{selected && <IconCheck size={12} />}</span>
                    <span className="ask-choice-copy">
                      <span className="ask-choice-title">{option.label}
                        {option.recommended && <span className="ask-recommended">{t('askRecommended')}</span>}
                      </span>
                      {option.description && <span className="ask-choice-description">{option.description}</span>}
                    </span>
                    {index < 9 && <kbd className="ask-key ask-choice-key" aria-hidden="true">{index + 1}</kbd>}
                  </button>
                )
              })}
              <button type="button" className="ask-choice ask-custom-toggle" aria-expanded={draft.customOpen}
                aria-controls={`${id}-custom`} data-filled={draft.custom.trim() !== '' || undefined}
                disabled={disabled} onClick={toggleCustom}>
                <span className="ask-choice-mark" aria-hidden="true"><IconPencil size={13} /></span>
                <span className="ask-choice-copy">
                  <span className="ask-choice-title">{t('askCustomOption')}</span>
                  {!draft.customOpen && draft.custom.trim() && <span className="ask-choice-description ask-custom-preview">{draft.custom}</span>}
                </span>
                {options.length < 9 && <kbd className="ask-key ask-choice-key" aria-hidden="true">{options.length + 1}</kbd>}
              </button>
            </div>
          )}
          <textarea id={`${id}-custom`} className="ask-custom-input" ref={customRef} hidden={!customVisible}
            rows={2} aria-label={t('askCustomOption')} placeholder={t('askCustomPlaceholder')}
            disabled={disabled} value={draft.custom}
            onCompositionStart={() => { composing.current = true }}
            onCompositionEnd={() => { composing.current = false }}
            onBlur={() => { composing.current = false }}
            onChange={(event) => {
              const custom = event.target.value
              update((previous) => ({ ...previous, selected: multi ? previous.selected : [], custom, skipped: false }))
            }} />
        </div>
        <div className="ask-editor-footer">
          {confirming ? (
            <div className="ask-confirm-strip" role="group" aria-label={t('askCancelConfirm')}>
              <span>{t('askCancelConfirm')}</span>
              <div className="ask-footer-actions">
                <button type="button" className="ask-action" ref={keepRef} onClick={keepAnswering}>{t('askKeep')}</button>
                <button type="button" className="ask-action danger" onClick={() => void settle(true)}>{t('askCancel')}</button>
              </div>
            </div>
          ) : (
            <>
              {submission === 'error' && <div className="ask-send-error" role="alert">{t('askSendError')}</div>}
              <div className="ask-footer-row">
                <div className="ask-footer-actions">
                  <button type="button" className="ask-action ask-dismiss" ref={cancelRef} disabled={busy}
                    onClick={() => setConfirming(true)}>{t('askCancel')}</button>
                  <button type="button" className="ask-action" disabled={disabled}
                    onClick={() => update((previous) => ({ ...emptyDraft(), skipped: !previous.skipped }))}>
                    {draft.skipped ? t('askUnskip') : t('askSkip')}
                  </button>
                </div>
                <div className="ask-footer-actions ask-footer-forward">
                  {total > 1 && <button type="button" className="ask-action ask-back" disabled={current === 0}
                    aria-label={t('askPrev')} title={t('askPrev')} onClick={() => goTo(current - 1)}><IconArrowLeft size={15} /></button>}
                  <button type="button" className="ask-action primary" disabled={primaryDisabled}
                    aria-keyshortcuts="Control+Enter Meta+Enter" onClick={primary}>
                    {submission === 'sending' ? t('askSending') : submission === 'syncing' ? t('askSyncing')
                      : ready || total === 1 ? t('askSubmit') : t('askNext')}
                    {!busy && <kbd className="ask-key" aria-hidden="true">{mac ? '⌘' : 'Ctrl'} ↵</kbd>}
                    {!busy && !ready && total > 1 && <IconArrowRight size={14} />}
                  </button>
                </div>
              </div>
              {!busy && !expired && (
                <div className="ask-key-guide" aria-hidden="true">
                  {options.length > 0 && <span><kbd>↑ ↓</kbd> {t('askKeysBrowse')}</span>}
                  {total > 1 && <span><kbd>← →</kbd> {t('askKeysPage')}</span>}
                  <span><kbd>Esc</kbd> {t('askCollapse')}</span>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  )
})

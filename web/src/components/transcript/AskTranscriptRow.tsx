import type { AskCardData } from '../../ask'
import { t } from '../../i18n'
import { IconChevron, IconToolAsk } from '../icons'
import '../AskCard.css'

const outcomeKeys = {
  answered: 'askResolvedAnswered',
  'timed-out': 'askResolvedTimeout',
  cancelled: 'askResolvedCancelled',
  unavailable: 'askResolvedUnavailable',
} as const

export function AskTranscriptRow({ ask, running }: { ask: AskCardData; running: boolean }) {
  const { questions, resolution } = ask
  const title = questions[0]?.question || t('askTitle')
  const status = resolution ? t(outcomeKeys[resolution.outcome]) : t(running ? 'askPending' : 'askUnanswered')
  const header = (
    <>
      <span className="ask-history-icon"><IconToolAsk size={14} /></span>
      <span className="ask-history-title" title={title}>{title}</span>
      {questions.length > 1 && <span className="ask-history-count">{t('askQuestionCount', { count: questions.length })}</span>}
      <span className="ask-history-status" data-outcome={resolution?.outcome}>{status}</span>
    </>
  )
  if (!resolution) return <div className="ask-history-line">{header}</div>
  const byId = new Map(resolution.answers?.map((answer) => [answer.id, answer]))
  return (
    <details className="ask-history">
      <summary className="ask-history-line">
        {header}<IconChevron className="ask-history-chevron" size={13} />
      </summary>
      <div className="ask-history-body">
        {resolution.reason && <p>{resolution.reason}</p>}
        <dl>
          {questions.map((question) => {
            const answer = byId.get(question.id)
            const custom = answer?.custom?.trim()
            return (
              <div className="ask-history-pair" key={question.id}>
                <dt>{question.question}</dt>
                <dd>
                  {answer?.skipped ? <span className="ask-history-muted">{t('askSkipped')}</span>
                    : !answer?.selected.length && !custom ? <span className="ask-history-muted">{t('askUnanswered')}</span>
                      : <>
                        {answer?.selected.map((label) => <span className="ask-history-chip" key={label}>{label}</span>)}
                        {custom && <span className="ask-history-custom">{custom}</span>}
                      </>}
                </dd>
              </div>
            )
          })}
        </dl>
      </div>
    </details>
  )
}

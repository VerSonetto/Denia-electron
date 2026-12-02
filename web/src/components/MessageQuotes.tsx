import { Quotes } from '@phosphor-icons/react'
import type { QuotedContext } from '../types'
import './DialogueQuotes.css'

/** Already-sent reference snapshots, shown above the message they were attached to. */
export function MessageQuotes({ quotes }: { quotes: QuotedContext[] }) {
  return <div className="message-quotes">
    {quotes.map(({ title, text }, index) => (
      <details key={index} className="message-quote">
        <summary title={title}><Quotes size={13} aria-hidden="true" /><span>{title}</span></summary>
        <div className="message-quote-text">{text}</div>
      </details>
    ))}
  </div>
}

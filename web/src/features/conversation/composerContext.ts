import { t } from '../../i18n'
import { sessionDisplayTitle } from '../../sessionDisplay'
import type { SessionEnvelope, SessionSummary } from '../../types'
import type { TrajectoryQuote } from '../../trajectory'
import { parseLeadingCommand } from '../../pages/slash'

// Same wire limits as Electron's parsePromptQuotes.
export const CONTEXT_QUOTE_LIMIT = 64 * 1024
export const CONTEXT_QUOTES_TOTAL_LIMIT = 256 * 1024
export const CONTEXT_QUOTE_COUNT_LIMIT = 32
export const RECENT_DIALOGUE_LIMIT = 12
const encoder = new TextEncoder()
export const utf8Bytes = (text: string): number => encoder.encode(text).length

export interface DialogueMessage {
  seq: number
  role: 'user' | 'assistant'
  text: string
}

export function sameProjectPath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  const normalize = (path: string) => {
    const slashes = path.replace(/\\/g, '/')
    const normalized = slashes.replace(/\/+$/, '')
    return /^[a-z]:\//i.test(slashes) || slashes.startsWith('//') ? normalized.toLowerCase() : normalized
  }
  return normalize(a) === normalize(b)
}

export function isSessionInReferenceScope(
  session: SessionSummary, projectId: string | null | undefined, projectPath: string | null,
): boolean {
  // A project may have multiple roots. Only older entries with no project ID
  // should fall back to comparing paths (different projects can share a root).
  return projectId && session.project_id
    ? projectId === session.project_id
    : sameProjectPath(session.cwd, projectPath)
}

export function utf8Prefix(text: string, limit: number): string {
  let bytes = 0
  let end = 0
  for (const character of text) {
    const code = character.codePointAt(0)!
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
    if (bytes + size > limit) break
    bytes += size
    end += character.length
  }
  return text.slice(0, end)
}

/** No system/agent injections, summaries, attachment payloads, reasoning or tools. */
export function extractDialogueMessages(events: readonly SessionEnvelope[]): DialogueMessage[] {
  const messages: DialogueMessage[] = []
  for (const event of events) {
    if (event.type === 'user-message' && !event.injected && event.text.trim()) {
      messages.push({ seq: event.seq, role: 'user', text: event.text })
    } else if (event.type === 'assistant-message') {
      const text = event.blocks.filter(block => block.type === 'text').map(block => block.text).join('\n\n')
      if (text.trim()) messages.push({ seq: event.seq, role: 'assistant', text })
    }
  }
  return messages
}

export function dialogueRole(role: DialogueMessage['role']): string {
  return t(role === 'user' ? 'contextUser' : 'contextAssistant')
}

function messageHeader({ role, seq }: DialogueMessage): string {
  return `### ${dialogueRole(role)} · #${seq}`
}

function messageBlock(message: DialogueMessage): string {
  return `${messageHeader(message)}\n${message.text}`
}

function titleOf(session: Pick<SessionSummary, 'id' | 'title' | 'excerpt'>, prefix: string): string {
  return utf8Prefix(`${prefix}: ${sessionDisplayTitle(session)}`, 200).trimEnd()
}

function fitMessage(message: DialogueMessage, bytes = CONTEXT_QUOTE_LIMIT): string {
  const block = messageBlock(message)
  if (utf8Bytes(block) <= bytes) return block
  const notice = `\n\n${t('contextMessageTruncated')}`
  return utf8Prefix(block, bytes - utf8Bytes(notice)) + notice
}

export function buildSessionContextQuote(
  session: SessionSummary,
  messages: readonly DialogueMessage[],
  options: { kind: 'recent'; hasMoreBefore: boolean } | { kind: 'selected' },
): TrajectoryQuote {
  if (!messages.length) throw new Error(t('contextSessionEmpty'))
  // Explicit choices are never silently shrunk; validation rejects an oversized set.
  const chronological = [...messages].sort((a, b) => a.seq - b.seq)
  if (options.kind === 'selected') {
    return {
      id: `session:${session.id}:messages:${chronological.map(item => item.seq).join(',')}`,
      title: titleOf(session, chronological.length === 1
        ? t('contextMessageQuote')
        : t('contextSelectedQuote', { n: chronological.length })),
      text: chronological.map(messageBlock).join('\n\n'),
    }
  }

  const notice = `${t('contextSessionTruncated')}\n\n`
  const recent = messages.slice(-RECENT_DIALOGUE_LIMIT)
  const complete = recent.map(messageBlock).join('\n\n')
  let text = complete
  if (options.hasMoreBefore || messages.length > recent.length || utf8Bytes(complete) > CONTEXT_QUOTE_LIMIT) {
    const budget = CONTEXT_QUOTE_LIMIT - utf8Bytes(notice)
    const blocks: string[] = []
    let used = 0
    for (let index = recent.length - 1; index >= 0; index -= 1) {
      const block = messageBlock(recent[index])
      const size = utf8Bytes(block) + (blocks.length ? 2 : 0)
      if (size > budget - used) break
      blocks.push(block)
      used += size
    }
    text = notice + (blocks.length ? blocks.reverse().join('\n\n') : fitMessage(recent[recent.length - 1], budget))
  }
  return { id: `session:${session.id}`, title: titleOf(session, t('contextSessionQuote')), text }
}

export function validateContextQuotes(quotes: readonly TrajectoryQuote[]): void {
  if (quotes.length > CONTEXT_QUOTE_COUNT_LIMIT) throw new Error(t('contextQuoteCountLimit', { n: CONTEXT_QUOTE_COUNT_LIMIT }))
  let total = 0
  for (const quote of quotes) {
    const bytes = utf8Bytes(quote.text)
    if (!quote.text.trim() || bytes > CONTEXT_QUOTE_LIMIT || !quote.title.trim() || utf8Bytes(quote.title) > 200) {
      throw new Error(t('contextQuoteTooLarge'))
    }
    total += bytes
  }
  if (total > CONTEXT_QUOTES_TOTAL_LIMIT) throw new Error(t('contextQuotesTooLarge'))
}

export function validateQuoteCommand(text: string, quotes: readonly TrajectoryQuote[]): void {
  if (!quotes.length) return
  const command = parseLeadingCommand(text)
  if (command?.kind === 'goal' || command?.kind === 'compact' || (command?.kind === 'plan' && !command.rest?.trim())) {
    throw new Error(t('contextQuoteLocalCommand'))
  }
}

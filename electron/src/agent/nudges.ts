// Runtime nudges: short model-only reminders injected at a step boundary.
//
// Static rules belong in the system prompt; nudges are for runtime cadence.
// The only surviving one is the max-token resume: a cut-off answer cannot be
// finished by a format rule, so correctness needs the reminder. Cadence
// nagging (silent steps, todo lists) does not belong in the runtime.

export const MAX_TOKENS_NUDGE_CHANNEL = 'nudge-max-tokens'

/** Bounded resumes after a `max-tokens` finish; the step cap still applies. */
export const DEFAULT_MAX_TOKEN_CONTINUES = 2

export const MAX_TOKENS_NUDGE = [
  '<system-reminder>',
  '上一段回答因输出 token 上限被截断。直接从中断处继续，不要道歉或复述已完成的内容；剩余工作较多时拆成更小的步骤。',
  '</system-reminder>',
].join('\n')

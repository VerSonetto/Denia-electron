// Runtime nudges: short model-only reminders injected at a step boundary.
//
// Static rules belong in the system prompt; nudges are for runtime cadence.
// Each one is budgeted to once per turn (max-token resume: a small capped
// count) and says "ignore if not applicable" so it cannot become noise.

export const SILENT_NUDGE_CHANNEL = 'nudge-silent-turn'
export const TODO_NUDGE_CHANNEL = 'nudge-todo-list'
export const MAX_TOKENS_NUDGE_CHANNEL = 'nudge-max-tokens'

/** Consecutive tool steps without model text before suggesting a progress update. */
export const DEFAULT_SILENT_NUDGE_AFTER_STEPS = 6
/** Tool steps within one turn before suggesting a todo list. */
export const DEFAULT_TODO_NUDGE_AFTER_STEPS = 6
/** Bounded resumes after a `max-tokens` finish; the step cap still applies. */
export const DEFAULT_MAX_TOKEN_CONTINUES = 2

export const SILENT_NUDGE = [
  '<system-reminder>',
  '你已经连续执行了多步工具操作，期间没有向用户同步进展。如果还在工作，先用一句话说明当前进展、关键发现或阻塞；如果确实无话可说，忽略此提醒继续工作。',
  '</system-reminder>',
].join('\n')

export const TODO_NUDGE = [
  '<system-reminder>',
  '本轮已经连续执行了多步工具操作。如果任务包含多个独立步骤且还没有用 todo_write 跟踪，考虑现在建立或更新任务列表；如果只是连续读取或任务很简单，忽略此提醒。',
  '</system-reminder>',
].join('\n')

export const MAX_TOKENS_NUDGE = [
  '<system-reminder>',
  '上一段回答因输出 token 上限被截断。直接从中断处继续，不要道歉或复述已完成的内容；剩余工作较多时拆成更小的步骤。',
  '</system-reminder>',
].join('\n')

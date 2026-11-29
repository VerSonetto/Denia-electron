// The `ask` tool: the model asks the human a structured question and blocks.
//
// Two modes per question, chosen by the model: single-select (default) and
// multi-select (`multiSelect: true`). Whatever the option list looks like, the
// UI always appends one extra option that lets the human type their own answer
// in place — so a question is never a dead end.
//
// The tool owns its schema, validation, and the event pair (`ask-requested` /
// `ask-resolved`). The channel itself is the host's: it parks the request and
// settles it from HTTP, on timeout, or when the turn is cancelled.

import { randomUUID } from 'node:crypto'

import type { AskOption, AskQuestion, AskResolution } from '../core/wire.ts'
import type { Tool } from './types.ts'
import { askTimeout, renderAskResolution } from '../agent/ask.ts'
import { optionalNumber, schema, textOutput, toolError } from './types.ts'

/** Questions per call: a batch is one interruption, not an interview. */
const MAX_QUESTIONS = 8
/** Options per question; beyond this the card stops being scannable. */
const MAX_OPTIONS = 12

const DESCRIPTION = `向用户提问并阻塞等待回答:只在真正需要用户拍板时用(方案取舍、范围确认、缺信息无法继续)。
两种模式由你选择:options 配 multiSelect:true 为多选,缺省单选。
选项之后 UI 总会追加一个"自己填写"的选项,用户点开就能输入,所以纯自由文本提问可以不给 options。
用法:
- questions: 问题数组,每项 {id, question, header?, detail?, options?, multiSelect?};id 由你指定,原样回显在回答里用于配对。
- options: [{label, description?, recommended?}];推荐项用 recommended: true 标记(结构化字段,不要写进 label)。
- timeoutMs: 等待预算,缺省 5 分钟,上限 30 分钟;到点按超时结算,不会永久挂起。
回答形态:answers: [{id, selected:[标签], custom?, skipped?}],外加 outcome。
outcome:answered 已作答 / timed-out 未在预算内作答(据现有信息继续,不要重复追问)/ cancelled 用户放弃(不要沿这条路径继续)/ unavailable 当前会话无法提问(自行决策并写明假设)。
纪律:能用工具查证的事实不要问;能给出合理默认的先做,把假设写进结论;一次把相关问题问全,不要连珠炮式反复打断。`

interface ParsedAsk {
  questions: AskQuestion[]
  timeoutMs: number
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Parse and validate the question set. Throws `ToolArgumentError` on bad input. */
export function parseAskArgs(args: Record<string, unknown>): ParsedAsk {
  const rawQuestions = args.questions
  if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
    throw new Error('questions 必须是非空数组,每项含 id 与 question')
  }
  if (rawQuestions.length > MAX_QUESTIONS) {
    throw new Error(`一次最多问 ${MAX_QUESTIONS} 个问题;请合并后重发`)
  }
  const seenIds = new Set<string>()
  const questions: AskQuestion[] = []
  for (const entry of rawQuestions) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new Error('questions 的每一项都必须是对象')
    }
    const record = entry as Record<string, unknown>
    const id = text(record.id)
    if (id === '') throw new Error('每个问题都需要非空的 id')
    if (seenIds.has(id)) throw new Error(`问题 id 重复:${id}`)
    seenIds.add(id)
    const question = text(record.question)
    if (question === '') throw new Error(`问题 ${id} 的 question 不能为空`)

    const rawOptions = record.options
    const options: AskOption[] = []
    if (rawOptions !== undefined && rawOptions !== null) {
      if (!Array.isArray(rawOptions)) throw new Error(`问题 ${id} 的 options 必须是数组`)
      if (rawOptions.length > MAX_OPTIONS) {
        throw new Error(`问题 ${id} 的选项过多(${rawOptions.length} 个,上限 ${MAX_OPTIONS} 个)`)
      }
      const labels = new Set<string>()
      for (const item of rawOptions) {
        if (typeof item !== 'object' || item === null || Array.isArray(item)) {
          throw new Error(`问题 ${id} 的选项必须是对象`)
        }
        const option = item as Record<string, unknown>
        const label = text(option.label)
        if (label === '') throw new Error(`问题 ${id} 存在空选项标签`)
        if (labels.has(label)) throw new Error(`问题 ${id} 的选项标签重复:${label}`)
        labels.add(label)
        const description = text(option.description)
        options.push({
          label,
          ...(description === '' ? {} : { description }),
          ...(option.recommended === true ? { recommended: true } : {}),
        })
      }
    }

    const header = text(record.header)
    const detail = text(record.detail)
    questions.push({
      id,
      question,
      ...(header === '' ? {} : { header }),
      ...(detail === '' ? {} : { detail }),
      ...(options.length === 0 ? {} : { options }),
      ...(record.multiSelect === true ? { multiSelect: true } : {}),
      // The custom-answer option is not optional: it is the escape hatch the
      // UI always renders, so a question can never be unanswerable.
      allowCustom: true,
    })
  }
  return { questions, timeoutMs: askTimeout(optionalNumber(args, 'timeoutMs')) }
}

export const AskTool: Tool = {
  schema: schema('ask', DESCRIPTION, {
    type: 'object',
    additionalProperties: false,
    properties: {
      questions: {
        type: 'array',
        description: '要问用户的问题;一次问全相关问题,不要分多轮反复打断。',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', description: '本问题的稳定 id,回答里原样回显。' },
            question: { type: 'string', description: '要问用户的具体问题。' },
            header: { type: 'string', description: '可选短标题(如"确认""选择模式")。' },
            detail: { type: 'string', description: '可选补充说明(可含 markdown),渲染在问题下方。' },
            options: {
              type: 'array',
              description: '可选项;推荐项用 recommended: true 标记。UI 会在末尾追加"自己填写"。',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  label: { type: 'string', description: '简短的用户可见标签(也是回答取值)。' },
                  description: { type: 'string', description: '一句话说明取舍或影响。' },
                  recommended: { type: 'boolean', description: '标记为推荐项;UI 会高亮。缺省 false。' },
                },
                required: ['label'],
              },
            },
            multiSelect: { type: 'boolean', description: '是否允许多选;缺省单选。' },
          },
          required: ['id', 'question'],
        },
      },
      timeoutMs: {
        type: 'integer',
        description: '等待预算(毫秒);缺省 300000(5 分钟),上限 1800000(30 分钟)。',
      },
    },
    required: ['questions'],
  }),

  async execute(args, ctx) {
    let parsed: ParsedAsk
    try {
      parsed = parseAskArgs(args)
    } catch (error) {
      return toolError(
        error instanceof Error ? error.message : String(error),
        '修正后重新发起提问:questions 为非空数组,每项含 id 与 question',
      )
    }
    // request id and call id stay separate: the call id is what the UI hangs
    // the card on, the request id identifies this parking (a retried call must
    // not inherit the old request's answer).
    const requestId = `ask-${randomUUID()}`
    const unavailable = (reason: string): ReturnType<typeof textOutput> => {
      const resolution: AskResolution = { outcome: 'unavailable', answers: [], reason }
      return textOutput(renderAskResolution(resolution).content)
    }
    if (!ctx.ask) return unavailable('该调用没有绑定应答通道')
    if (ctx.cancel.aborted) {
      return textOutput(renderAskResolution({ outcome: 'cancelled', answers: [] }).content)
    }

    ctx.emit({
      type: 'ask-requested',
      request_id: requestId,
      call_id: ctx.callId,
      questions: parsed.questions,
      timeout_ms: parsed.timeoutMs,
    })
    const resolution = await ctx.ask.ask(
      {
        sessionId: ctx.sessionId,
        requestId,
        callId: ctx.callId,
        questions: parsed.questions,
        timeoutMs: parsed.timeoutMs,
      },
      ctx.cancel,
    )
    ctx.emit({ type: 'ask-resolved', request_id: requestId, resolution })
    return textOutput(renderAskResolution(resolution).content)
  },
}

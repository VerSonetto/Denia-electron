// File tools: read_file, write_file, edit.
//
// Path resolution and the sandbox boundary live in `resolvePath`; tools never
// touch a path the model supplied without going through it.

import fs from 'node:fs'
import path from 'node:path'

import type { ToolContext } from './types.ts'
import type { ToolOutput } from '../core/wire.ts'
import { adaptReplacement, dominantEol, eolOf, findEditMatches, type Eol } from './edit-match.ts'
import { readViewKey } from './read-state.ts'
import {
  expectString,
  optionalBoolean,
  optionalNumber,
  resolvePath,
  schema,
  textOutput,
  toolError,
} from './types.ts'

const DEFAULT_READ_LIMIT = 400
const MAX_LINE_CHARS = 4000

function cancelled(tool: string) {
  return {
    content: '[工具错误] 命令被用户中断',
    isError: true,
    errorIdentity: { name: tool, code: 'cancelled' },
  }
}

function guardLine(line: string): string {
  if (line.length <= MAX_LINE_CHARS) return line
  return line.slice(0, MAX_LINE_CHARS) + '…[本行超长,已截断]'
}

/**
 * Back up the file before a write tool changes it. A failed backup aborts the
 * write: proceeding would leave the rewind history unable to restore the file.
 */
function backupBeforeWrite(file: string, ctx: ToolContext): ToolOutput | null {
  if (!ctx.fileHistory) return null
  try {
    ctx.fileHistory.trackBeforeWrite(file)
    return null
  } catch (error) {
    return toolError(
      `文件历史备份失败:${error instanceof Error ? error.message : String(error)}`,
      '备份失败时不会写入;可重试一次,持续失败请报告',
    )
  }
}

export const ReadFileTool = {
  schema: schema(
    'read_file',
    '读取一个 UTF-8 文本文件;相对路径锚定项目主目录,大文件用 offset/limit 分页。读文件用它,不要用 bash cat/head/tail/sed。',
    {
      type: 'object',
      properties: {
        path: { type: 'string', description: '文件路径;相对路径锚定项目主目录。' },
        offset: { type: 'integer', minimum: 1, default: 1, description: '1-based 起始行号,默认 1。' },
        limit: { type: 'integer', minimum: 1, default: DEFAULT_READ_LIMIT, description: '本次最多读取的行数,默认 400。' },
      },
      required: ['path'],
    },
  ),
  async execute(args: Record<string, unknown>, ctx: ToolContext) {
    const raw = expectString(args, 'path')
    if (ctx.cancel.aborted) return cancelled('read_file')
    const offset = Math.max(1, Math.round(optionalNumber(args, 'offset') ?? 1))
    const limit = Math.max(1, Math.round(optionalNumber(args, 'limit') ?? DEFAULT_READ_LIMIT))
    let file: string
    try {
      file = resolvePath(ctx.cwd, raw, ctx.confined, ctx.roots)
    } catch (error) {
      return toolError(error instanceof Error ? error.message : String(error), '相对路径锚定项目主目录')
    }
    // A repeat read of an unchanged view is a wasted call: the earlier result is
    // still on the model surface, so only a pointer to it is worth the tokens.
    let stamp: { mtimeMs: number; size: number } | null = null
    try {
      const stat = await fs.promises.stat(file)
      stamp = { mtimeMs: stat.mtimeMs, size: stat.size }
    } catch {
      // No stat → no de-dup; the read below reports the real failure.
    }
    const viewKey = readViewKey(file, offset, limit)
    if (stamp !== null && ctx.readState?.isUnchanged(viewKey, stamp) === true) {
      return textOutput(
        `${raw} 第 ${offset} 行起（limit=${limit}）自上次读取以来未变更,内容同上一条读取结果,无需重复读取。若确实需要重看,请先改 offset/limit,或改动文件后重试。`,
      )
    }
    let text: string
    try {
      text = await fs.promises.readFile(file, 'utf8')
    } catch (error) {
      return toolError(
        `读取 ${raw} 失败:${error instanceof Error ? error.message : String(error)}`,
        '确认文件存在、是文本文件,且当前权限允许读取',
      )
    }
    const allLines = text.split('\n')
    const startIndex = offset - 1
    let truncatedLine = false
    const slice = allLines.slice(startIndex, startIndex + limit).map((line) => {
      if (line.length > MAX_LINE_CHARS) truncatedLine = true
      return guardLine(line)
    })
    const count = slice.length
    const end = count === 0 ? offset : offset + count - 1
    let content = `${raw} 第 ${offset}-${end} 行（${count} 行）:\n${slice.join('\n')}`
    if (count === 0 && startIndex >= allLines.length) {
      content += `\n\n(offset=${offset} 超出文件末尾;文件共 ${allLines.length} 行,可用 offset=1..${allLines.length} 之间的值)`
    } else if (count === limit) {
      content += `\n\n(已达 limit=${limit};文件可能还有更多行,用 offset=${end + 1} 继续读取)`
    }
    if (truncatedLine) {
      content += `\n\n(本页有超长行被截断;如需完整行内容,请缩小读取范围或用 grep 定位,不要假定已看到整行)`
    }
    return textOutput(
      content,
      stamp === null ? undefined : { readStamp: { key: viewKey, ...stamp } },
    )
  },
}

export const WriteFileTool = {
  schema: schema(
    'write_file',
    '写入 UTF-8 文本文件:自动创建父目录,已存在则整体覆盖。新建或全量重写用它;局部修改用 edit。不要用 bash 重定向或 heredoc 写文件。',
    {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目标文件路径;相对路径锚定项目主目录。' },
        content: { type: 'string', description: '完整文件内容(整体覆盖写入)。' },
      },
      required: ['path', 'content'],
    },
  ),
  async execute(args: Record<string, unknown>, ctx: ToolContext) {
    const raw = expectString(args, 'path')
    if (ctx.cancel.aborted) return cancelled('write_file')
    const content = expectString(args, 'content')
    let file: string
    try {
      file = resolvePath(ctx.cwd, raw, ctx.confined, ctx.roots)
    } catch (error) {
      return toolError(
        error instanceof Error ? error.message : String(error),
        '相对路径锚定项目主目录;沙箱开启时不能写项目目录之外的路径',
      )
    }
    ctx.turnChanges?.beforeWrite(file)
    const backupError = backupBeforeWrite(file, ctx)
    if (backupError) return backupError
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, content, 'utf8')
    } catch (error) {
      return toolError(`写入 ${raw} 失败:${error instanceof Error ? error.message : String(error)}`)
    }
    // The bytes changed: every cached view of this path is stale.
    ctx.readState?.forgetPath(file)
    return textOutput(`已写入 ${raw}（${Buffer.byteLength(content, 'utf8')} 字节）。`)
  },
}

interface EditSpec {
  old_string: string
  new_string: string
  replace_all?: boolean
}

function parseEditSpecs(args: Record<string, unknown>): EditSpec[] {
  const edits = args.edits
  if (Array.isArray(edits) && edits.length > 0) {
    return edits.map((item) => {
      if (typeof item !== 'object' || item === null) throw new Error('edits 的每一项必须是对象')
      const record = item as Record<string, unknown>
      if (typeof record.old_string !== 'string' || typeof record.new_string !== 'string') {
        throw new Error('edits 的每一项都必须包含 old_string 与 new_string 字符串')
      }
      return {
        old_string: record.old_string,
        new_string: record.new_string,
        replace_all: record.replace_all === true,
      }
    })
  }
  const oldString = args.old_string
  const newString = args.new_string
  if (typeof oldString !== 'string' || typeof newString !== 'string') {
    throw new Error('单处编辑需要 old_string 与 new_string;多处编辑用 edits 数组')
  }
  return [{ old_string: oldString, new_string: newString, replace_all: args.replace_all === true }]
}

function lineOfIndex(text: string, index: number): number {
  let line = 1
  for (let cursor = 0; cursor < index; cursor += 1) {
    if (text.charCodeAt(cursor) === 10) line += 1
  }
  return line
}

export const EditTool = {
  schema: schema(
    'edit',
    '对项目内一个 UTF-8 文件做精确字符串替换。改一处用 old_string+new_string(可选 replace_all);多处只给 edits 数组。除换行风格(CRLF/LF)与文件头 BOM 外,old_string 须逐字符一致,默认唯一。替换文本沿用原位置的换行风格。原子应用,任一失败则整次不写入。不要用 bash sed/awk 改文件。',
    {
      type: 'object',
      required: ['path'],
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: '相对路径锚定项目主目录。' },
        old_string: { type: 'string', minLength: 1, description: '要被替换的原文,除外换行风格与文件头 BOM 外须与文件内容逐字符一致。' },
        new_string: { type: 'string', description: '替换后的文本;删除内容时给空串。' },
        replace_all: { type: 'boolean', description: '替换全部出现,默认要求唯一。' },
        edits: {
          type: 'array',
          minItems: 1,
          description: '多处编辑:按顺序原子应用。',
          items: {
            type: 'object',
            properties: {
              old_string: { type: 'string', minLength: 1, description: '要被替换的原文,除外换行风格与文件头 BOM 外须与文件内容逐字符一致。' },
              new_string: { type: 'string', description: '替换后的文本;删除内容时给空串。' },
              replace_all: { type: 'boolean' },
            },
            required: ['old_string', 'new_string'],
            additionalProperties: false,
          },
        },
      },
    },
  ),
  async execute(args: Record<string, unknown>, ctx: ToolContext) {
    const raw = expectString(args, 'path')
    if (ctx.cancel.aborted) return cancelled('edit')
    let specs: EditSpec[]
    try {
      specs = parseEditSpecs(args)
    } catch (error) {
      return toolError(
        error instanceof Error ? error.message : String(error),
        '单处编辑:{"path":"...","old_string":"...","new_string":"..."};多处编辑:{"path":"...","edits":[...]}',
      )
    }
    if (specs.length === 0) return toolError('至少需要一个编辑项')
    let file: string
    try {
      file = resolvePath(ctx.cwd, raw, ctx.confined, ctx.roots)
    } catch (error) {
      return toolError(error instanceof Error ? error.message : String(error))
    }
    let text: string
    try {
      text = await fs.promises.readFile(file, 'utf8')
    } catch (error) {
      return toolError(`读取 ${raw} 失败:${error instanceof Error ? error.message : String(error)}`)
    }

    let working = text
    let firstLine: number | null = null
    for (const spec of specs) {
      if (spec.old_string.length === 0) return toolError('old_string 不能为空')
      const matches = findEditMatches(working, spec.old_string, spec.replace_all === true)
      if (matches.length === 0) {
        return toolError(
          `在 ${raw} 中找不到 old_string 的匹配(已忽略换行风格与 BOM 差异)`,
          '先用 read_file 确认原文(空白与换行都要一致),或缩小 old_string 的范围',
        )
      }
      if (matches.length > 1 && spec.replace_all !== true) {
        return toolError(
          `old_string 在 ${raw} 中出现了 ${matches.length} 次`,
          '补充上下文使匹配唯一,或设置 replace_all=true 替换全部',
        )
      }
      const first = matches[0]!
      if (firstLine === null) firstLine = lineOfIndex(working, first.start)
      // Replace from the end so earlier offsets stay valid. Each replacement
      // follows the line-ending style of the region it replaces; the whole
      // file is scanned for a fallback only when a single-line region gains
      // lines, so the common one-line edit does no extra work.
      const adaptsLines = spec.new_string.includes('\r') || spec.new_string.includes('\n')
      let fallback: Eol | undefined
      for (let index = matches.length - 1; index >= 0; index -= 1) {
        const match = matches[index]!
        const matched = working.slice(match.start, match.end)
        const replacement = adaptsLines
          ? adaptReplacement(
              spec.new_string,
              matched,
              eolOf(matched) ?? (fallback ??= dominantEol(working)),
            )
          : spec.new_string
        working = working.slice(0, match.start) + replacement + working.slice(match.end)
      }
    }
    ctx.turnChanges?.beforeWrite(file)
    const backupError = backupBeforeWrite(file, ctx)
    if (backupError) return backupError
    try {
      fs.writeFileSync(file, working, 'utf8')
    } catch (error) {
      return toolError(`写入 ${raw} 失败:${error instanceof Error ? error.message : String(error)}`)
    }
    ctx.readState?.forgetPath(file)
    return textOutput(`已在 ${raw} 应用 ${specs.length} 处替换(首次替换发生在第 ${firstLine ?? 1} 行)。`)
  },
}

export const fileTools = [ReadFileTool, WriteFileTool, EditTool]

// Kept for future callers that need the same argument coercion.
export { optionalBoolean }
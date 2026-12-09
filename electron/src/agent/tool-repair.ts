// 工具调用参数的保守修复。
//
// 模型偶尔会把参数写成围栏代码块、带尾随逗号、带字面换行或截断的 JSON。
// 这些错误有唯一的、可明确判定的修法；缺失字段、含糊的语义和需要猜测的值
// 一律不修，调用继续走原来的 `bad-arguments` 失败路径。
//
// 修复后的值必须重新通过 `validateToolArguments` 才会交给权限门与工具执行：
// 修复只解决格式，不放宽工具自己的参数契约。

/** 会话内首次修复时注入的通道；同一会话只注入一次。 */
export const TOOL_ARGUMENTS_REPAIRED_CHANNEL = 'tool-arguments-repaired'

/** 首次修复的 model-only 提示：告诉模型格式错了，后续必须输出合法 JSON。 */
export const TOOL_ARGUMENTS_REPAIRED_NOTICE = [
  '<system-reminder>',
  '上一次工具调用参数格式有误（JSON 或 schema 不符），已自动修复；之后请严格输出合法 JSON 并符合工具参数 schema。',
  '</system-reminder>',
].join('\n')

/** JSON.parse 失败的哨兵值（JSON.parse 成功时不会返回该 Symbol）。 */
const UNPARSED = Symbol('unparsed')
type MaybeParsed = unknown | typeof UNPARSED

const MAX_SCHEMA_DEPTH = 32

/** 只接受普通十进制数字串；十六进制、+1、.5 之类不做猜测。 */
const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function jsonEquals(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false
  }
  try {
    return JSON.stringify(left) === JSON.stringify(right)
  } catch {
    return false
  }
}

function schemaTypes(schema: Record<string, unknown>): string[] {
  const raw = schema.type
  if (typeof raw === 'string') return [raw]
  if (Array.isArray(raw)) return raw.filter((item): item is string => typeof item === 'string')
  return []
}

/** JSON Schema 的 `type` 判定；不认识的类型名放行（保守子集不做承诺）。 */
function typeMatches(value: unknown, type: string): boolean {
  switch (type) {
    case 'object':
      return isRecord(value)
    case 'array':
      return Array.isArray(value)
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    default:
      return true
  }
}

/**
 * 校验参数是否符合 JSON Schema 的保守子集。
 *
 * 只实现有明确语义的关键字：type/required/properties/additionalProperties/
 * items/enum/minimum/maximum/minLength/maxLength/anyOf/oneOf。未知关键字
 * （`$ref`、`pattern`、`format` 等）不产生错误，避免把工具 schema 里更丰富的
 * 约束误报成参数错误。`oneOf` 按“任一分支通过”处理：这里只证明值可执行。
 */
export function validateToolArguments(value: unknown, schema: unknown): string[] {
  const errors: string[] = []
  validateAt(value, schema, '$', errors, 0)
  return errors
}

function validateAt(
  value: unknown,
  schema: unknown,
  path: string,
  errors: string[],
  depth: number,
): void {
  if (depth > MAX_SCHEMA_DEPTH || !isRecord(schema)) return

  const types = schemaTypes(schema)
  if (types.length > 0 && !types.some((type) => typeMatches(value, type))) {
    errors.push(`${path} 必须是 ${types.join(' 或 ')}`)
    return
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    if (!schema.enum.some((member) => jsonEquals(member, value))) {
      errors.push(`${path} 不在枚举范围内`)
    }
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      errors.push(`${path} 不能小于 ${schema.minimum}`)
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      errors.push(`${path} 不能大于 ${schema.maximum}`)
    }
  }

  if (typeof value === 'string') {
    const length = [...value].length
    if (typeof schema.minLength === 'number' && length < schema.minLength) {
      errors.push(`${path} 长度不能小于 ${schema.minLength}`)
    }
    if (typeof schema.maxLength === 'number' && length > schema.maxLength) {
      errors.push(`${path} 长度不能大于 ${schema.maxLength}`)
    }
  }

  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? schema.properties : {}
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key !== 'string') continue
        if (!Object.hasOwn(value, key)) errors.push(`${path}.${key} 缺少必填字段`)
      }
    }
    for (const [key, subschema] of Object.entries(properties)) {
      if (Object.hasOwn(value, key)) {
        validateAt(value[key], subschema, `${path}.${key}`, errors, depth + 1)
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(properties, key)) errors.push(`${path}.${key} 不是允许的字段`)
      }
    }
  }

  if (Array.isArray(value) && schema.items !== undefined) {
    if (Array.isArray(schema.items)) {
      for (let index = 0; index < value.length; index += 1) {
        const subschema = schema.items[index]
        if (subschema !== undefined) validateAt(value[index], subschema, `${path}[${index}]`, errors, depth + 1)
      }
    } else {
      for (let index = 0; index < value.length; index += 1) {
        validateAt(value[index], schema.items, `${path}[${index}]`, errors, depth + 1)
      }
    }
  }

  const branches = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : null
  if (branches !== null && branches.length > 0) {
    const matched = branches.some((branch) => {
      const branchErrors: string[] = []
      validateAt(value, branch, path, branchErrors, depth + 1)
      return branchErrors.length === 0
    })
    if (!matched) errors.push(`${path} 不满足 anyOf/oneOf 的任一分支`)
  }
}

export interface ToolArgumentRepairSuccess {
  ok: true
  value: Record<string, unknown>
  /** 实际生效的修复短标签（去重、按应用顺序）。 */
  repairs: string[]
}

export interface ToolArgumentRepairFailure {
  ok: false
  reason: string
}

/**
 * 修复原始参数文本并校验。
 *
 * 只做可明确判定的格式修复与 schema 指示的取值形态修正；任何一步失败都返回
 * `ok: false`，调用方应保留原始参数走原有失败路径。
 */
export function repairToolArguments(
  raw: string,
  schema: unknown,
): ToolArgumentRepairSuccess | ToolArgumentRepairFailure {
  const repaired = repairText(raw)
  if ('failure' in repaired) return { ok: false, reason: repaired.failure }
  const { value, repairs } = repaired
  // 顶层也可能是一个「字符串化的对象」（schema 期望 object 而模型给的是
  // JSON 字符串），所以形态修正要先于「必须是对象」的判定。
  const shaped = repairValueShapes(value, schema, repairs, 0)
  if (!isRecord(shaped)) return { ok: false, reason: '参数必须是 JSON 对象' }
  const errors = validateToolArguments(shaped, schema)
  if (errors.length > 0) return { ok: false, reason: errors.join('；') }
  return { ok: true, value: shaped, repairs: [...new Set(repairs)] }
}

function repairText(raw: string): { value: unknown; repairs: string[] } | { failure: string } {
  const repairs: string[] = []
  let text = raw.trim()
  if (text === '') return { value: {}, repairs: ['empty-arguments'] }

  let value = tryParseJson(text)
  if (value !== UNPARSED) return { value, repairs }

  let parsed: MaybeParsed = UNPARSED
  const settle = (): boolean => {
    parsed = tryParseJson(text)
    return parsed !== UNPARSED
  }

  const fenced = stripCodeFence(text)
  if (fenced !== null) {
    text = fenced
    repairs.push('strip-code-fence')
  }
  if (settle()) return { value: parsed, repairs }

  const quoted = convertSingleQuotedStrings(text)
  if (quoted.changed) {
    text = quoted.text
    repairs.push('single-quotes')
  }
  if (settle()) return { value: parsed, repairs }

  const controls = escapeControlCharsInStrings(text)
  if (controls.changed) {
    text = controls.text
    repairs.push('escape-control-chars')
  }
  if (settle()) return { value: parsed, repairs }

  const commas = removeTrailingCommas(text)
  if (commas.changed) {
    text = commas.text
    repairs.push('trailing-comma')
  }
  if (settle()) return { value: parsed, repairs }

  const firstValue = firstCompleteValue(text)
  if (firstValue.changed) {
    text = firstValue.text
    repairs.push('trailing-text')
  }
  if (settle()) return { value: parsed, repairs }

  const closing = closeTruncated(text)
  if (closing !== null) {
    text = closing.text
    if (closing.quote) repairs.push('close-string')
    if (closing.brackets > 0) repairs.push('close-brackets')
  }
  if (settle()) return { value: parsed, repairs }

  return { failure: `无法修复为合法 JSON:${parseErrorOf(text)}` }
}

function tryParseJson(text: string): MaybeParsed {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return UNPARSED
  }
}

function parseErrorOf(text: string): string {
  try {
    JSON.parse(text)
    return ''
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** 整体包在 Markdown 围栏里时去掉围栏；围栏不成对则保持原样。 */
function stripCodeFence(text: string): string | null {
  const match = /^```[A-Za-z0-9_-]*[ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*```$/.exec(text)
  return match ? match[1]!.trim() : null
}

/** 跳过一段双引号字符串，返回结束引号之后的下标（未闭合时返回文本末尾）。 */
function skipDoubleQuoted(text: string, start: number): number {
  let index = start + 1
  while (index < text.length) {
    const ch = text[index]!
    if (ch === '\\') {
      index += 2
      continue
    }
    if (ch === '"') return index + 1
    index += 1
  }
  return text.length
}

/**
 * 单引号字符串换成双引号。
 *
 * 只接受内容里没有双引号、也没有反斜杠的片段：双引号会与 JSON 定界冲突，
 * 反斜杠序列（如 Windows 路径里的 `\t`）换成 JSON 后语义会变，宁可不修。
 */
function convertSingleQuotedStrings(text: string): { text: string; changed: boolean } {
  let out = ''
  let index = 0
  let changed = false
  while (index < text.length) {
    const ch = text[index]!
    if (ch === '"') {
      const end = skipDoubleQuoted(text, index)
      out += text.slice(index, end)
      index = end
      continue
    }
    if (ch === "'") {
      const closing = closingSingleQuote(text, index + 1)
      if (closing === null) {
        out += ch
        index += 1
        continue
      }
      out += `"${escapeControls(text.slice(index + 1, closing))}"`
      index = closing + 1
      changed = true
      continue
    }
    out += ch
    index += 1
  }
  return { text: out, changed }
}

function closingSingleQuote(text: string, from: number): number | null {
  for (let index = from; index < text.length; index += 1) {
    const ch = text[index]!
    if (ch === '\\' || ch === '"') return null
    if (ch === "'") return index
  }
  return null
}

/** 双引号字符串里的字面控制字符转义；字符串外的内容不动。 */
function escapeControlCharsInStrings(text: string): { text: string; changed: boolean } {
  let out = ''
  let index = 0
  let inString = false
  let changed = false
  while (index < text.length) {
    const ch = text[index]!
    if (!inString) {
      out += ch
      if (ch === '"') inString = true
      index += 1
      continue
    }
    if (ch === '\\') {
      out += text.slice(index, index + 2)
      index += 2
      continue
    }
    if (ch === '"') {
      out += ch
      inString = false
      index += 1
      continue
    }
    const code = ch.codePointAt(0)!
    if (code < 0x20) {
      out += controlEscape(ch, code)
      changed = true
      index += 1
      continue
    }
    out += ch
    index += 1
  }
  return { text: out, changed }
}

function escapeControls(text: string): string {
  let out = ''
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    out += code < 0x20 ? controlEscape(ch, code) : ch
  }
  return out
}

function controlEscape(ch: string, code: number): string {
  if (ch === '\n') return '\\n'
  if (ch === '\r') return '\\r'
  if (ch === '\t') return '\\t'
  if (ch === '\b') return '\\b'
  if (ch === '\f') return '\\f'
  return `\\u${code.toString(16).padStart(4, '0')}`
}

/** 去掉 `,` 与后续 `}`/`]` 之间的逗号；字符串内的逗号不受影响。 */
function removeTrailingCommas(text: string): { text: string; changed: boolean } {
  let out = ''
  let index = 0
  let inString = false
  let changed = false
  while (index < text.length) {
    const ch = text[index]!
    if (inString) {
      if (ch === '\\') {
        out += text.slice(index, index + 2)
        index += 2
        continue
      }
      if (ch === '"') inString = false
      out += ch
      index += 1
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      index += 1
      continue
    }
    if (ch === ',') {
      let look = index + 1
      while (look < text.length && /\s/.test(text[look]!)) look += 1
      const next = text[look]
      if (next === '}' || next === ']') {
        changed = true
        index += 1
        continue
      }
    }
    out += ch
    index += 1
  }
  return { text: out, changed }
}

/** 从首个 `{`/`[` 扫描到配对的结束括号，返回结束后一位下标。 */
function scanBalanced(text: string, start: number): number | null {
  let depth = 0
  let inString = false
  let escaped = false
  for (let index = start; index < text.length; index += 1) {
    const ch = text[index]!
    if (inString) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{' || ch === '[') {
      depth += 1
      continue
    }
    if (ch === '}' || ch === ']') {
      depth -= 1
      if (depth === 0) return index + 1
      if (depth < 0) return null
    }
  }
  return null
}

/** 顶层对象后跟多余文本时只保留第一个完整值。 */
function firstCompleteValue(text: string): { text: string; changed: boolean } {
  if (text[0] !== '{' && text[0] !== '[') return { text, changed: false }
  const end = scanBalanced(text, 0)
  if (end === null || end >= text.length) return { text, changed: false }
  if (text.slice(end).trim() === '') return { text, changed: false }
  return { text: text.slice(0, end), changed: true }
}

/**
 * 从尾部补齐截断的结构：未闭合字符串补引号，未闭合的 `{`/`[` 按栈顺序补齐。
 *
 * 只补已经写出的结构；互补后 JSON 仍无法解析（例如停在冒号或逗号后）就放弃，
 * 不替模型补任何缺失的值。
 */
function closeTruncated(text: string): { text: string; quote: boolean; brackets: number } | null {
  const stack: string[] = []
  let inString = false
  let escaped = false
  for (const ch of text) {
    if (inString) {
      if (escaped) {
        escaped = false
        continue
      }
      if (ch === '\\') {
        escaped = true
        continue
      }
      if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{') stack.push('}')
    else if (ch === '[') stack.push(']')
    else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return null
    }
  }
  // 末尾是孤立反斜杠：无法判断转义意图，不能补。
  if (inString && escaped) return null
  let suffix = inString ? '"' : ''
  for (let index = stack.length - 1; index >= 0; index -= 1) suffix += stack[index]!
  if (suffix === '') return null
  return { text: text + suffix, quote: inString, brackets: stack.length }
}

/**
 * 按 schema 明确指示修正取值形态。
 *
 * 只在映射唯一时生效：字符串化的 object/array 要解析成同样的结构，数字串要
 * 是普通十进制，布尔串只认 `true`/`false`，枚举只做大小写与连字符/空格到
 * 下划线的归一化。其他情况保持原值，交给最终校验拒绝。
 */
function repairValueShapes(
  value: unknown,
  schema: unknown,
  repairs: string[],
  depth: number,
): unknown {
  if (depth > MAX_SCHEMA_DEPTH || !isRecord(schema)) return value
  let next = value
  const types = schemaTypes(schema)
  const type = types.length === 1 ? types[0] : undefined

  if (typeof next === 'string') {
    if (type === 'object') {
      const parsed = tryParseJson(next)
      if (isRecord(parsed)) {
        next = parsed
        repairs.push('string-to-object')
      }
    } else if (type === 'array') {
      const parsed = tryParseJson(next)
      if (Array.isArray(parsed)) {
        next = parsed
        repairs.push('string-to-array')
      }
    } else if (type === 'number' || type === 'integer') {
      const trimmed = next.trim()
      if (DECIMAL.test(trimmed)) {
        const numeric = Number(trimmed)
        if (Number.isFinite(numeric) && (type !== 'integer' || Number.isInteger(numeric))) {
          next = numeric
          repairs.push('string-to-number')
        }
      }
    } else if (type === 'boolean') {
      const trimmed = next.trim()
      if (trimmed === 'true' || trimmed === 'false') {
        next = trimmed === 'true'
        repairs.push('string-to-boolean')
      }
    }
  }

  if (typeof next === 'string' && Array.isArray(schema.enum)) {
    const member = normalizedEnumMember(next, schema.enum)
    if (member !== undefined) {
      next = member
      repairs.push('enum-normalize')
    }
  }

  if (isRecord(next) && isRecord(schema.properties)) {
    const copy: Record<string, unknown> = { ...next }
    for (const [key, subschema] of Object.entries(schema.properties)) {
      if (Object.hasOwn(copy, key)) {
        copy[key] = repairValueShapes(copy[key], subschema, repairs, depth + 1)
      }
    }
    next = copy
  }
  if (Array.isArray(next) && isRecord(schema.items)) {
    next = next.map((item) => repairValueShapes(item, schema.items, repairs, depth + 1))
  }
  return next
}

/** 大小写或连字符/空格差异的唯一枚举成员；已是成员或存在歧义时返回 undefined。 */
function normalizedEnumMember(value: string, members: unknown[]): string | undefined {
  if (members.some((member) => typeof member === 'string' && member === value)) return undefined
  const target = normalizeEnumValue(value)
  if (target === '') return undefined
  const hits = members.filter(
    (member): member is string => typeof member === 'string' && normalizeEnumValue(member) === target,
  )
  return hits.length === 1 ? hits[0] : undefined
}

function normalizeEnumValue(value: string): string {
  return value.trim().toLowerCase().replace(/[-\s_]+/g, '_')
}

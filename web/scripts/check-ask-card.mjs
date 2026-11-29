import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const web = (path) => readFileSync(`${root}src/${path}`, 'utf8').replace(/\r\n/g, '\n')

const card = web('components/AskCard.tsx')

/* ---- 两种运作模式 ---- */

assert.ok(
  card.includes("const multi = question.multiSelect === true"),
  '多选由题目的 multiSelect 决定,单选是缺省',
)
assert.ok(
  card.includes("role={multi ? 'checkbox' : 'radio'}") &&
    card.includes("role={multi ? 'group' : 'radiogroup'}"),
  '单选渲染 radiogroup/radio,多选渲染 group/checkbox',
)
assert.ok(
  /const selected = draft\.selected\.includes\(label\)\s*\n\s*\? draft\.selected\.filter/.test(card),
  '多选切换是增删单个标签,不覆盖已选项',
)

/* ---- 末尾的「自己填写」是选项之一,点开就地输入 ---- */

assert.ok(
  card.includes("t('askCustomOption')"),
  '自定义输入以选项形式出现(有独立标签)',
)
assert.ok(
  card.includes('className="ask-option ask-custom-toggle"'),
  '自定义项与普通选项同权重同外观,位于选项列末尾',
)
assert.ok(
  card.includes('aria-expanded={editing}'),
  '自定义项暴露展开态',
)
assert.ok(
  card.includes('onClick={() => (editing ? fieldRef.current?.focus() : openCustom())}'),
  '点一下就地展开并聚焦,不跳转菜单',
)
assert.ok(
  card.includes('{editing && (') && card.includes('<textarea'),
  '输入框只在该项被点开后才出现',
)
// 收起即无输入框:没有常驻的独立输入行。
assert.equal(
  /ask-options[\s\S]*?<textarea/.test(
    card.slice(0, card.indexOf('{editing && (')),
  ),
  false,
  '选项列里不应有常驻输入框',
)

/* ---- 自定义答案与预设选项互斥(单选)/并存(多选) ---- */

assert.ok(
  /selected: multi \? draft\.selected : \[\],\s*\n\s*custom: draft\.custom,/.test(card),
  '点开自定义项时:单选清空其它选择,多选保留勾选',
)
assert.ok(
  /selected: multi \? draft\.selected : \[\],\s*\n\s*custom,/.test(card),
  '输入自定义文本时:单选以自定义为准,多选保留勾选',
)
assert.ok(
  card.includes('if (!multi && draft.custom.trim() !== \'\') onAdvance()'),
  '单选回车即视为答完并前进',
)

/* ---- 自定义项不可关闭 ---- */

assert.ok(
  !card.includes('allowCustom &&'),
  '「自己填写」不能由模型开关关掉:任何预设选项都不该是死路',
)

/* ---- 提交时单选以自定义为准 ---- */

assert.ok(
  card.includes("selected: question.multiSelect === true ? draft.selected : custom === '' ? draft.selected : []"),
  '提交时单选填了自定义就不该同时回传选项标签',
)

/* ---- 样式与文案同步 ---- */

const css = web('styles/panels.css')
assert.ok(css.includes('.ask-custom-toggle'), '自定义项沿用选项样式并有自己的状态')
assert.ok(css.includes('.ask-custom.open .ask-custom-toggle'), '展开态可见')
assert.ok(css.includes('.ask-custom.filled .ask-custom-toggle'), '已填写态可见')

const i18n = web('i18n.ts')
for (const key of ['askCustomOption', 'askCustomHint', 'askCustomOnly']) {
  assert.ok(i18n.includes(`${key}:`), `文案 ${key} 存在`)
  assert.equal(
    i18n.split(`${key}:`).length - 1,
    2,
    `文案 ${key} 中英两套齐备`,
  )
}

console.log('ok   ask card: single/multi modes and the trailing custom option')

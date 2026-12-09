// 对话内可视化界面的设置与模型侧说明。
//
// 两个契约必须成立:
//   1) 开关只从共享设置的 `console.richRendering` 读取,缺省关闭;
//   2) 关闭时系统提示词里**不能**出现这段说明 —— 它会被写进缓存前缀,
//      教模型一种用不上的输出既浪费 token,也会让模型照着输出却渲染成
//      代码块。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DEFAULT_RICH_RENDERING,
  VISUAL_UI_SECTION,
  loadRichRendering,
} from '../src/agent/rich-rendering.ts'
import { buildSystemPrompt } from '../src/agent/system-prompt.ts'
import { saveSettingsNamespace } from '../src/config.ts'

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'denia-rich-rendering-'))
}

const PERMISSION = { sandbox: 'project-write', approval: 'on-request', reviewer: 'user', collaboration: 'default' } as const

test('the visual-ui capability is off by default', () => {
  const home = tempHome()
  assert.deepEqual(loadRichRendering(home), DEFAULT_RICH_RENDERING)
  assert.equal(DEFAULT_RICH_RENDERING.visualUi, false)
})

test('the console namespace is the single source for both switches', () => {
  const home = tempHome()
  saveSettingsNamespace(home, 'console', { richRendering: { svg: false, visualUi: true } })
  assert.deepEqual(loadRichRendering(home), { svg: false, visualUi: true })
})

test('a malformed or partial value falls back per key instead of resetting everything', () => {
  const home = tempHome()
  saveSettingsNamespace(home, 'console', { richRendering: { visualUi: true } })
  assert.deepEqual(loadRichRendering(home), { svg: true, visualUi: true })
  saveSettingsNamespace(home, 'console', { richRendering: 'nonsense' })
  assert.deepEqual(loadRichRendering(home), DEFAULT_RICH_RENDERING)
})

test('the section describes the fence contract the renderer actually enforces', () => {
  // 说明与解析器必须对齐:模型照这里写出来的东西要能通过 parseUiSpec。
  assert.match(VISUAL_UI_SECTION, /denia-ui/)
  for (const kind of [
    'heading', 'text', 'card', 'list', 'table', 'stats',
    'progress', 'chart', 'actions', 'choices', 'divider',
  ]) {
    assert.match(VISUAL_UI_SECTION, new RegExp(`\\b${kind}\\b`), `missing ${kind}`)
  }
  assert.match(VISUAL_UI_SECTION, /static/)
  assert.match(VISUAL_UI_SECTION, /interactive/)
})

test('the section is only appended when the caller opts in', () => {
  const base = {
    cwd: '/tmp/project',
    sandbox: false,
    permission: PERMISSION,
    tools: [],
  }
  const off = buildSystemPrompt(base)
  assert.doesNotMatch(off, /对话内界面/)
  const on = buildSystemPrompt({
    ...base,
    extraSections: [{ name: 'visual-ui', text: VISUAL_UI_SECTION }],
  })
  assert.match(on, /对话内界面/)
})

test('an empty section never adds a heading', () => {
  const prompt = buildSystemPrompt({
    cwd: '/tmp/project',
    sandbox: false,
    permission: PERMISSION,
    tools: [],
    extraSections: [{ name: 'visual-ui', text: '   ' }],
  })
  assert.doesNotMatch(prompt, /对话内界面/)
})

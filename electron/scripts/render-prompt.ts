// 渲染当前实际生效的系统提示词（几种典型场景）
import { writeFileSync } from 'node:fs'
import { buildSystemPrompt, buildRuntimeContext } from '../src/agent/system-prompt.ts'
import { ToolRegistry } from '../src/tools/index.ts'
import { presetState } from '../src/core/permission.ts'

const BUILTIN = ToolRegistry.builtin().schemas()
const base = {
  cwd: 'D:/project_develop/Denia-electron',
  sandbox: false,
  permission: presetState('full-access'),
  model: 'aicat/deepseek-v4.1-flash',
  provider: 'magpie',
}

const out: string[] = []
const push = (title: string, body: string) => {
  out.push(`\n${'='.repeat(78)}\n${title}\n${'='.repeat(78)}\n\n${body}\n`)
}

push('① 完整工具集（主代理，执行模式）', buildSystemPrompt({ ...base, tools: BUILTIN }))

push('② 无工具（纯问答）', buildSystemPrompt({ ...base, tools: [] }))

push(
  '③ 子代理（read-only，只授予 read_file / grep / send_message）',
  buildSystemPrompt({
    ...base,
    permission: presetState('read-only'),
    tools: ['read_file', 'grep', 'send_message', 'write_file', 'spawn_agent'].map((name) => ({
      name, description: '', parameters: { type: 'object', properties: {} },
    })) as never,
    subagent: {
      name: 'explore',
      instructions: '只读调查代码，不修改任何文件。',
      permissionCeiling: 'read-only',
      effectiveTools: ['read_file', 'grep', 'send_message'],
      parentPersona: '你是 denia 驱动的 AI 编码 agent。',
    },
  }),
)

push(
  '④ 运行时上下文（作为对话内注入的 snapshot，不在 system 前缀里）',
  buildRuntimeContext({ ...base, apiBase: 'http://127.0.0.1:43655' }),
)

push(
  '⑤ 计划模式下的运行时上下文',
  buildRuntimeContext({ ...base, permission: presetState('project-write', 'plan') }),
)

writeFileSync(new URL('./prompt-sample.md', import.meta.url), out.join(''), 'utf-8')
console.log('written scripts/prompt-sample.md')

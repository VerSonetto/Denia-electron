// Knowledge tools must be recognizable in the transcript: a dedicated icon
// per tool, a human title, and a summary that never falls back to raw JSON.

import assert from 'node:assert/strict'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { build } from 'esbuild'

const web = fileURLToPath(new URL('..', import.meta.url))
const out = join(web, 'node_modules', '.knowledge-tools.mjs')
await build({
  stdin: {
    contents: `export { toolMeta } from './src/components/transcript/toolMeta';
      export { IconToolKnowledgeSearch, IconToolKnowledgeRead, IconTool } from './src/components/icons';
      export { toolCallSummary } from './src/toolDisplay';`,
    resolveDir: web,
    sourcefile: 'knowledge-tools-entry.tsx',
    loader: 'tsx',
  },
  outfile: out,
  bundle: true,
  format: 'esm',
  platform: 'node',
  jsx: 'automatic',
  external: ['react', 'react-dom', 'react/jsx-runtime'],
  loader: { '.css': 'empty' },
  logLevel: 'silent',
})

const { toolMeta, IconToolKnowledgeSearch, IconToolKnowledgeRead, IconTool, toolCallSummary } =
  await import(`${pathToFileURL(out).href}?t=${Date.now()}`)

const search = toolMeta('knowledge_search')
const read = toolMeta('knowledge_read')
assert.equal(search.title, '知识库检索')
assert.equal(read.title, '知识库读取')
assert.equal(search.icon.type, IconToolKnowledgeSearch, 'search uses the magnifier-on-book icon')
assert.equal(read.icon.type, IconToolKnowledgeRead, 'read uses the open-book icon')
assert.notEqual(search.icon.type, IconTool, 'search must not fall back to the generic tool icon')
assert.notEqual(read.icon.type, IconTool, 'read must not fall back to the generic tool icon')

assert.equal(toolCallSummary('knowledge_search', '{"query":"Agent 插件 字段"}'), 'Agent 插件 字段')
const readSummary = toolCallSummary('knowledge_read', '{"documentId":"abcdefghijklmnop","sectionId":"s2"}')
assert.match(readSummary, /^abcdefghij…/)
assert.match(readSummary, /s2/)

console.log('ok   knowledge tools have dedicated transcript icons and readable summaries')

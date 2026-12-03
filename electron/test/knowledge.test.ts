import assert from 'node:assert/strict'
import fs, { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { extractHtmlPage } from '../src/knowledge/html.ts'
import { KnowledgeService } from '../src/knowledge/service.ts'
import { startHost } from '../src/host/server.ts'
import { startMockGateway, writeConfig, type GatewayRequest } from './helpers/mock-gateway.ts'

function tempHome(): string {
  return mkdtempSync(path.join(os.tmpdir(), 'denia-knowledge-'))
}

async function waitForSource(
  service: KnowledgeService,
  baseId: string,
  sourceId: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const source = service.list().find((base) => base.id === baseId)?.sources.find((entry) => entry.id === sourceId)
    if (source && source.status !== 'importing') return
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  throw new Error('source import timed out')
}

test('markdown import keeps sections, code and tables readable', async () => {
  const home = tempHome()
  const service = new KnowledgeService({ home })
  try {
    const base = service.create('Agent docs')
    const [source] = service.importMarkdown(base.id, [{
      name: 'agent.md',
      text: [
        '# Agent 插件',
        '',
        '## Agent 插件',
        '',
        '插件可以添加一个 Agent。',
        '',
        '### agent 导出',
        '',
        '| 字段 | 含义 |',
        '| --- | --- |',
        '| id | 标识 |',
        '| config | 配置文件 |',
        '',
        '### connect',
        '',
        'connect(input) 返回要写入的键。',
        '',
        '```js',
        'export function connect({ gateway }) {',
        '  return { base: gateway.v1 }',
        '}',
        '```',
        '',
        '## 其他',
        '',
        '这一段不属于 Agent 插件。',
      ].join('\n'),
    }])
    assert.ok(source)
    await waitForSource(service, base.id, source.id)

    const hits = service.store.search([base.id], 'Agent 插件 connect 字段', 6)
    assert.ok(hits.length > 0)
    const agentHit = hits.find((hit) => hit.heading.includes('Agent 插件'))
    assert.ok(agentHit, 'expected an Agent 插件 hit')

    // A section read includes descendants but stops at the next sibling.
    const sections = service.store.sectionsOf(base.id, agentHit.documentId)
    const agentSection = sections.find((section) => section.title === 'Agent 插件' && section.level === 2)
    assert.ok(agentSection)
    const sectionPage = service.store.read(base.id, agentHit.documentId, agentSection.id, 0, 20_000)
    assert.match(sectionPage.text, /agent 导出/)
    assert.match(sectionPage.text, /connect\(input\)/)
    assert.match(sectionPage.text, /export function connect/)
    assert.match(sectionPage.text, /config \| 配置文件/)
    assert.doesNotMatch(sectionPage.text, /这一段不属于/)

    // Full document pagination reconstructs every block.
    const document = service.store.document(base.id, agentHit.documentId)
    let cursor = 0
    let text = ''
    for (;;) {
      const page = service.store.read(base.id, document.id, null, cursor, 120)
      text += page.text
      if (page.done) break
      assert.ok(page.nextCursor !== null)
      cursor = page.nextCursor
    }
    assert.ok(Array.from(text).length >= document.charCount)
    assert.match(text, /## 其他/)
  } finally {
    service.dispose()
    rmSync(home, { recursive: true, force: true })
  }
})

test('HTML extraction drops site chrome and keeps anchors, code and tables', () => {
  const page = extractHtmlPage(`<!doctype html>
    <html><head><title>编写插件 | magpie</title></head>
    <body>
      <nav>导航不应出现</nav>
      <header>页头不应出现</header>
      <main>
        <article>
          <h1>编写插件</h1>
          <h2 id="agents">Agent 插件</h2>
          <p>插件可以添加一个 Agent。</p>
          <h3>agent 导出</h3>
          <table><tr><th>字段</th><th>含义</th></tr><tr><td>id</td><td>标识</td></tr></table>
          <pre><code class="language-js">export const agent = { id: "aider" }</code></pre>
        </article>
      </main>
      <aside>侧栏不应出现</aside>
    </body></html>`)
  assert.equal(page.title, '编写插件')
  assert.ok(page.blocks.some((block) => block.kind === 'heading' && block.text === 'Agent 插件' && block.anchor === 'agents'))
  assert.ok(page.blocks.some((block) => block.kind === 'code' && block.lang === 'js'))
  assert.ok(page.blocks.some((block) => block.kind === 'table' && block.text.includes('| id | 标识 |')))
  assert.doesNotMatch(page.text, /导航不应出现/)
  assert.doesNotMatch(page.text, /页头不应出现/)
  assert.doesNotMatch(page.text, /侧栏不应出现/)
})

test('a conversation can search and fully read a selected knowledge base', async (t) => {
  const home = tempHome()
  const cwd = path.join(home, 'workspace')
  const webDir = path.join(home, 'web')
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(webDir, { recursive: true })
  t.after(() => rmSync(home, { recursive: true, force: true }))

  let readCall = false
  const mock = await startMockGateway((request: GatewayRequest) => {
    const toolMessages = request.messages.filter((message) => message.role === 'tool')
    const lastTool = toolMessages.at(-1)
    const toolText = typeof lastTool?.content === 'string' ? lastTool.content : ''
    if (toolText.includes('knowledge_read') || toolText.includes('《Agent 文档》')) {
      if (toolText.includes('connect(input)')) {
        readCall = true
        return { text: 'Agent 插件通过 agent 导出声明字段，connect 返回要写入配置的键。' }
      }
    }
    if (toolText.includes('documentId=')) {
      const match = /documentId=(\S+) sectionId=(\S+)/u.exec(toolText)
      if (match) {
        return {
          calls: [{
            name: 'knowledge_read',
            arguments: { documentId: match[1], sectionId: match[2] },
          }],
        }
      }
    }
    return {
      calls: [{
        name: 'knowledge_search',
        arguments: { query: 'Agent 插件 字段 connect' },
      }],
    }
  })
  writeConfig(home, mock.baseURL)
  const host = await startHost({ home, webDir, port: 0, browser: null, projectsRoot: cwd })
  try {
    const post = async (route: string, body: object) => fetch(`${host.baseUrl}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const createdBase = await post('/api/knowledge', { name: 'Agent 文档' })
    assert.equal(createdBase.status, 201)
    const base = (await createdBase.json() as { base: { id: string } }).base
    const imported = await post(`/api/knowledge/${base.id}/markdown`, {
      files: [{
        name: 'agent.md',
        text: [
          '# Agent 插件',
          '',
          '## Agent 插件',
          '',
          '插件可以添加一个 Agent。',
          '',
          '### agent 导出',
          '',
          '| 字段 | 含义 |',
          '| --- | --- |',
          '| id | 标识 |',
          '',
          '### connect',
          '',
          'connect(input) 返回要写入的键。',
        ].join('\n'),
      }],
    })
    assert.equal(imported.status, 202)
    const source = (await imported.json() as { sources: { id: string }[] }).sources[0]!
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const listed = await (await fetch(`${host.baseUrl}/api/knowledge`)).json() as {
        bases: { id: string; sources: { id: string; status: string }[] }[]
      }
      const status = listed.bases.find((entry) => entry.id === base.id)?.sources.find((entry) => entry.id === source.id)?.status
      if (status === 'ready') break
      await new Promise((resolve) => setTimeout(resolve, 30))
    }

    const createdSession = await post('/api/sessions', { cwd })
    assert.equal(createdSession.status, 201)
    const sessionId = (await createdSession.json() as { session: { id: string } }).session.id

    const rejected = await post(`/api/sessions/${sessionId}/prompt`, {
      prompt: 'test',
      knowledgeBaseIds: ['kb_missing'],
    })
    assert.equal(rejected.status, 400)
    assert.equal((await rejected.json() as { error: { code: string } }).error.code, 'knowledge/not-found')

    const sent = await post(`/api/sessions/${sessionId}/prompt`, {
      prompt: 'Agent 插件要导出什么字段？',
      knowledgeBaseIds: [base.id],
    })
    assert.equal(sent.status, 202)
    for (let attempt = 0; attempt < 300 && host.driver.isRunning(sessionId); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.ok(!host.driver.isRunning(sessionId))
    assert.equal(readCall, true, 'the model should have read the section')

    const withTools = mock.requests.find((request) => request.tools?.some((tool) => tool.function.name === 'knowledge_search'))
    assert.ok(withTools)
    assert.ok(withTools.tools?.some((tool) => tool.function.name === 'knowledge_read'))
    assert.ok(withTools.messages.some((message) => typeof message.content === 'string' && message.content.includes('[知识库上下文')))

    const readResult = mock.requests
      .flatMap((request) => request.messages)
      .find((message) => message.role === 'tool' && typeof message.content === 'string' && message.content.includes('connect(input)'))
    assert.ok(readResult)
    assert.match(String(readResult.content), /agent 导出/)
    assert.match(String(readResult.content), /\| id \| 标识 \|/)

    // The next turn without a selection must not expose the tools and must
    // replace the previous retrieval context with an explicit end marker.
    await post(`/api/sessions/${sessionId}/prompt`, { prompt: '换一个问题，不使用知识库' })
    for (let attempt = 0; attempt < 300 && host.driver.isRunning(sessionId); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    const last = mock.requests.findLast((request) =>
      request.messages.some((message) => message.content === '换一个问题，不使用知识库'))
    assert.ok(last)
    assert.ok(!last.tools?.some((tool) => tool.function.name === 'knowledge_search'))
    assert.ok(last.messages.some((message) => typeof message.content === 'string' && message.content.includes('[知识库上下文结束]')))
  } finally {
    // t.after owns cleanup; this keeps a failed assertion from leaving a host
    // listening until the process exits.
    await host.close().catch(() => {})
    await mock.close().catch(() => {})
  }
})

test('web import follows the sitemap and reads whole sections', async () => {
  const server = http.createServer((req, res) => {
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end('User-agent: *\nAllow: /\n')
      return
    }
    if (req.url === '/sitemap.xml') {
      res.writeHead(200, { 'content-type': 'application/xml' })
      res.end(`<?xml version="1.0"?><urlset>
        <url><loc>${origin}/docs/a</loc></url>
        <url><loc>${origin}/docs/b</loc></url>
      </urlset>`)
      return
    }
    const title = req.url === '/docs/b' ? '页面 B' : req.url === '/docs' ? '文档首页' : '页面 A'
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<html><head><title>${title}</title></head><body>
      <nav>导航</nav>
      <main><article>
        <h1>${title}</h1>
        <p>这是 ${title} 的正文内容，包含足够的文字用于建立索引。这一段会重复几次，确保抓取器认为页面有实际内容，而不是只有导航的空壳页面。</p>
        <p>第二段继续补充说明：文档页面通常包含标题、段落、代码和表格，知识库会按阅读顺序保存它们。</p>
        <h2 id="chapter">章节</h2>
        <p>章节正文。</p>
        <h3>子节</h3>
        <p>子节正文，应该随整章一起读出。</p>
      </article></main>
    </body></html>`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const home = tempHome()
  const service = new KnowledgeService({ home })
  try {
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const base = service.create('Web docs')
    const source = service.addWeb(base.id, `${origin}/docs`, 'auto')
    await waitForSource(service, base.id, source.id)
    const view = service.list().find((entry) => entry.id === base.id)
    assert.ok(view)
    assert.equal(view.sources[0]?.status, 'ready')
    assert.ok(view.documentCount >= 2, `expected multiple pages, got ${view.documentCount}`)
    const hits = service.store.search([base.id], '章节 子节 正文', 5)
    assert.ok(hits.length > 0)
    const hit = hits[0]!
    const read = service.store.read(base.id, hit.documentId, hit.sectionId, 0, 12_000)
    assert.match(read.text, /子节正文/)
  } finally {
    service.dispose()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(home, { recursive: true, force: true })
  }
})

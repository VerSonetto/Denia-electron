/* Composer 视觉预览:用真实组件 + 真实样式渲染输入框的各个状态(仅开发期自检)。 */
import { useEffect, useMemo, useRef, useState } from 'react'
import ReactDOM from 'react-dom/client'

import './styles.css'
import './styles.traj.css'
import './components/DialogueQuotes.css'
import './markdown.css'
import type * as api from './api'
import { ComposerAttachments } from './components/ComposerAttachments'
import { ComposerEditor } from './components/ComposerEditor'
import { ComposerMenus, type SlashCandidate } from './components/ComposerMenus'
import { ComposerToolbar } from './components/ComposerToolbar'
import { MarkdownText } from './markdown/MarkdownText'
import { QueuedMessagePanel } from './components/QueuedMessagePanel'
import { TodoPanel } from './components/TodoPanel'
import { renderDraft, syncEmptyMark } from './pages/editor'
import type {
  KnowledgeBaseView,
  KnowledgeSelection,
  ModelCatalog,
  ModelSelection,
  PastedImage,
  PendingAttachment,
  PermissionChoice,
  QueuedMessage,
  ReasoningEffortInfo,
  SessionSummary,
  TodoItem,
} from './types'
import type { TrajectoryQuote } from './trajectory'

const params = new URLSearchParams(window.location.search)
const theme = params.get('theme') === 'light' ? 'light' : 'dark'
document.documentElement.dataset.theme = theme

// 预览不连宿主:@ 提及搜索用固定候选垫底,其余 /api 请求直接回空对象。
const realFetch = window.fetch.bind(window)
window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (url.includes('/api/fs/mentions')) {
    return Promise.resolve(
      new Response(
        JSON.stringify({
          items: [
            { path: 'src/styles/composer.css', kind: 'file' },
            { path: 'src/components/ComposerToolbar.tsx', kind: 'file' },
            { path: 'src/components/ComposerEditor.tsx', kind: 'file' },
            { path: 'src/styles/', kind: 'directory' },
            { path: 'src/pages/SessionsPage.tsx', kind: 'file' },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
  }
  if (url.includes('/api/')) {
    return Promise.resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))
  }
  return realFetch(input, init)
}) as typeof window.fetch

const EFFORTS: ReasoningEffortInfo[] = [
  { id: 'none', name: '关闭', description: '不进行额外推理，直接作答。' },
  { id: 'low', name: '低', description: '少量推理，适合简单改动。' },
  { id: 'medium', name: '中', description: '均衡推理与速度。' },
  { id: 'high', name: '高', description: '充分推理，适合复杂任务。' },
  { id: 'max', name: '最高', description: '最大化推理深度，耗时最长。' },
]

const CATALOG: ModelCatalog = {
  routableProviders: ['anthropic', 'openai', 'google'],
  groups: [
    {
      id: 'anthropic',
      name: 'Anthropic',
      models: [
        { id: 'claude-opus-4-5', name: 'Claude Opus 4.5', description: '最强推理与长任务', contextWindow: 200_000, thinkingSupported: true, reasoning: { efforts: EFFORTS, defaultEffort: 'high' } },
        { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', description: '速度与质量均衡', contextWindow: 200_000, thinkingSupported: true, reasoning: { efforts: EFFORTS, defaultEffort: 'medium' } },
        { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', contextWindow: 200_000 },
      ],
    },
    {
      id: 'openai',
      name: 'OpenAI',
      models: [
        { id: 'gpt-5.1', name: 'GPT-5.1', description: '通用旗舰', contextWindow: 400_000, thinkingSupported: true, reasoning: { efforts: EFFORTS } },
        { id: 'gpt-5.1-mini', name: 'GPT-5.1 mini', contextWindow: 400_000 },
      ],
    },
    {
      id: 'google',
      name: 'Google',
      models: [
        { id: 'gemini-3-pro', name: 'Gemini 3 Pro', description: '超长上下文', contextWindow: 1_000_000, thinkingSupported: true, reasoning: { efforts: EFFORTS } },
      ],
    },
  ],
  failures: [],
}

const SELECTION: ModelSelection = { provider: 'anthropic', model: 'claude-opus-4-5', reasoningEffort: 'high' }

const CONTEXT: api.ContextBreakdownResponse = {
  breakdown: {
    systemTokens: 12_000,
    toolsTokens: 18_000,
    messageTokens: 54_000,
    parts: [
      { key: 'systemPrompt', chars: 40_000, tokens: 9_000 },
      { key: 'metaUserContext', chars: 8_000, tokens: 2_000 },
      { key: 'skills', chars: 4_000, tokens: 1_000 },
      { key: 'systemTools', chars: 44_000, tokens: 12_000 },
      { key: 'mcpTools', chars: 20_000, tokens: 6_000 },
      { key: 'messages', chars: 210_000, tokens: 54_000 },
    ],
  },
  pressure: { contextWindow: 200_000, pressureTokens: 84_000, projectedTokens: 92_000 },
  usage: { uncachedInputTokens: 1_000, outputTokens: 2_000, cacheReadTokens: 80_000, cacheWriteTokens: 0, reasoningTokens: 500 },
}

const SESSIONS: SessionSummary[] = [
  { id: 's1', created_at: Date.now() - 86_400_000, updated_at: Date.now() - 3_600_000, excerpt: '重构输入框样式', title: '输入框视觉优化' },
  { id: 's2', created_at: Date.now() - 172_800_000, updated_at: Date.now() - 7_200_000, excerpt: '修复分屏布局', title: '分屏布局修复' },
]

const KNOWLEDGE: KnowledgeBaseView[] = [
  { id: 'k1', name: 'Denia 架构文档', createdAt: 0, updatedAt: 0, sources: [], documentCount: 42, chunkCount: 900 },
  { id: 'k2', name: '设计规范', createdAt: 0, updatedAt: 0, sources: [], documentCount: 12, chunkCount: 300 },
]

const IMAGE: PastedImage = {
  name: 'screenshot-2026-12-04.png',
  mime: 'image/png',
  data: '',
  bytes: 120_000,
  preview:
    'data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4b5563"/><stop offset="1" stop-color="#1f2937"/></linearGradient></defs><rect width="144" height="144" fill="url(#g)"/><circle cx="52" cy="56" r="18" fill="#9ca3af"/><path d="M12 128l40-44 30 28 24-20 26 36z" fill="#6b7280"/></svg>',
    ),
}

const ATTACHMENTS: PendingAttachment[] = [
  { name: 'composer.css', path: 'D:/project_develop/Denia-electron/web/src/styles/composer.css' },
  { name: 'ComposerToolbar.tsx', path: 'D:/project_develop/Denia-electron/web/src/components/ComposerToolbar.tsx' },
]

const QUOTES: TrajectoryQuote[] = [
  { id: 'q1', title: '输入框控件架排布', text: '左端前置开关，右端发送链。' },
]

const SELECTED_KNOWLEDGE: KnowledgeSelection[] = [{ id: 'k1', name: 'Denia 架构文档' }]

const QUEUED: QueuedMessage[] = [
  { id: 'm1', text: '顺便把窄屏下的换行也检查一下', state: 'queued' },
  { id: 'm2', text: '再补一份深浅两套主题的对比', state: 'steering', mode: 'guide' },
]

const TODOS: TodoItem[] = [
  { content: '梳理输入框现有样式', status: 'completed' },
  { content: '重排控件架间距与层级', status: 'in_progress' },
  { content: '校对深浅两套主题', status: 'pending' },
]

const MENTIONS: api.MentionCandidate[] = [
  { path: 'src/styles/composer.css', kind: 'file' },
  { path: 'src/components/ComposerToolbar.tsx', kind: 'file' },
  { path: 'src/styles/', kind: 'directory' },
]

const SLASH: SlashCandidate[] = [
  { name: 'plan', kind: 'command', description: '先给出计划再动手', userOnly: false },
  { name: 'compact', kind: 'command', description: '压缩当前上下文', userOnly: false },
  { name: 'code-review', kind: 'skill', description: '审查本地未提交改动', userOnly: false },
  { name: 'deep-research', kind: 'skill', description: '多来源深度调研', userOnly: true },
]

const SLASH_KINDS = new Map<string, 'command' | 'skill'>([
  ['plan', 'command'],
  ['compact', 'command'],
  ['code-review', 'skill'],
  ['deep-research', 'skill'],
])

interface Variant {
  id: string
  label: string
  width?: number
  draft?: string
  placeholder?: string
  inert?: boolean
  optimizing?: boolean
  running?: boolean
  attachments?: boolean
  dock?: boolean
  mention?: boolean
  slash?: boolean
  compact?: boolean
  tight?: boolean
  mobile?: boolean
  permission?: PermissionChoice
  optimized?: boolean
  /** 挂载后自动点开的控件(用于预览各个浮层)。 */
  open?: string
}

function Composer({ variant }: { variant: Variant }) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const editorRef = useRef<HTMLDivElement | null>(null)
  const composingRef = useRef(false)
  const [permission, setPermission] = useState<PermissionChoice>(variant.permission ?? 'auto-edit')
  const [selection, setSelection] = useState<ModelSelection>(SELECTION)
  const [draft, setDraft] = useState(variant.draft ?? '')
  const promptEmpty = draft.trim().length === 0

  useEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    renderDraft(editor, variant.draft ?? '', SLASH_KINDS)
    syncEmptyMark(editor)
  }, [variant.draft])

  useEffect(() => {
    if (!variant.open) return
    const timer = window.setTimeout(() => {
      rootRef.current?.querySelector<HTMLElement>(variant.open!)?.click()
    }, 150)
    return () => window.clearTimeout(timer)
  }, [variant.open])

  const attachments = variant.attachments
  return (
    <div
      className="session-layout"
      ref={rootRef}
      data-phase={variant.inert ? 'hero' : 'active'}
      data-compact={variant.compact || undefined}
      data-tight={variant.tight || undefined}
      style={{
        width: variant.width ?? 860,
        maxWidth: '100%',
        height: variant.mobile ? 460 : 560,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
      }}
    >
      <div className="composer-seat">
        <div className={`composer-stack${variant.inert ? ' composer-hero' : ''}`}>
          {variant.dock && <QueuedMessagePanel messages={QUEUED} onInterject={() => {}} onGuide={() => {}} onEdit={() => {}} onDelete={() => {}} />}
          {variant.dock && <TodoPanel todos={TODOS} />}
          <div
            className={`prompt-panel${variant.inert ? ' pick-target' : ''}${variant.optimizing ? ' optimizing' : ''}`}
            ref={panelRef}
          >
            <ComposerAttachments
              quotes={attachments ? QUOTES : []}
              images={attachments ? [IMAGE, IMAGE] : []}
              attachments={attachments ? ATTACHMENTS : []}
              knowledge={attachments ? SELECTED_KNOWLEDGE : []}
              onRemoveQuote={() => {}}
              onRemoveImage={() => {}}
              onRemoveAttachment={() => {}}
              onRemoveKnowledge={() => {}}
            />
            <ComposerEditor
              promptScrollRef={() => {}}
              editorRef={editorRef}
              placeholderText={variant.placeholder ?? '给 Denia 发消息，@ 引用文件，/ 调用命令'}
              inert={Boolean(variant.inert)}
              optimizing={Boolean(variant.optimizing)}
              composerReady
              mentionOpen={Boolean(variant.mention)}
              mentionLoading={false}
              mentionItems={MENTIONS}
              mentionActive={0}
              composingRef={composingRef}
              onDraftChange={setDraft}
              syncPromptHeight={() => {}}
              refreshMenus={() => {}}
              onCopy={() => {}}
              onCut={() => {}}
              onPaste={() => {}}
              onDragOver={() => {}}
              onDrop={() => {}}
              onKeyDown={() => {}}
              onOpenPicker={() => {}}
            />
            <ComposerMenus
              mentionOpen={Boolean(variant.mention)}
              mentionItems={MENTIONS}
              mentionLoading={false}
              mentionQuery=""
              mentionActive={0}
              setMentionActive={() => {}}
              mentionMenuRef={null}
              closeMention={() => {}}
              pickMention={() => {}}
              slashOpen={Boolean(variant.slash)}
              slashItems={SLASH}
              slashActive={0}
              setSlashActive={() => {}}
              slashMenuRef={null}
              closeSlash={() => {}}
              pickSlash={() => {}}
            />
            <ComposerToolbar
              panelAnchorRef={panelRef}
              inert={Boolean(variant.inert)}
              optimizing={Boolean(variant.optimizing)}
              sending={false}
              running={Boolean(variant.running)}
              canOptimize={!promptEmpty}
              promptEmpty={promptEmpty}
              primaryStops={Boolean(variant.running)}
              contextProjectPath="D:/project_develop/Denia-electron"
              contextProjectId="p1"
              filesAvailable
              activeId="s0"
              sessions={SESSIONS}
              knowledgeBases={KNOWLEDGE}
              selectedKnowledgeIds={SELECTED_KNOWLEDGE.map((entry) => entry.id)}
              showAttachRow={Boolean(attachments)}
              permission={permission}
              permissionBusy={false}
              showApproveForMe
              selection={selection}
              catalog={CATALOG}
              activeEffort={selection.reasoningEffort}
              effortLevels={EFFORTS}
              optimizedPrompt={variant.optimized ? 'x' : null}
              context={CONTEXT}
              onOpenContextMenu={() => {}}
              onPickFiles={() => {}}
              onInsertFile={() => {}}
              onAddContextSession={async () => {}}
              onToggleKnowledge={() => {}}
              onInsertCommand={() => {}}
              onPermissionChange={setPermission}
              onSelectionChange={setSelection}
              onUndoOptimize={() => {}}
              onOptimize={() => {}}
              onStop={() => {}}
              onSend={() => {}}
            />
          </div>
        </div>
      </div>
    </div>
  )
}

const VARIANTS: Variant[] = [
  { id: 'empty', label: '空态' },
  { id: 'draft', label: '有输入（多行 + 卡片）', draft: '帮我把 /plan 里的第二步拆细一点，重点看 @src/styles/composer.css 的间距，\n顺便确认窄屏下不会挤到第二行。' },
  { id: 'attachments', label: '附件 + 引用 + 知识库', draft: '这张截图里的间距问题能一起修掉吗？', attachments: true },
  { id: 'running', label: '运行中（队列 / 任务清单）', dock: true, running: true, draft: '' },
  { id: 'optimizing', label: '优化中', optimizing: true, draft: '把输入框整体重做一遍，注意和整体界面的黑白体系保持一致。' },
  { id: 'inert', label: '未选项目', inert: true, placeholder: '选择一个项目开始对话' },
  { id: 'mention', label: '@ 提及菜单', draft: '看一下 @com', mention: true },
  { id: 'slash', label: '/ 命令菜单', draft: '/co', slash: true },
  { id: 'menu-model', label: '模型菜单', draft: '换个模型', open: '.model-chip' },
  { id: 'menu-permission', label: '权限菜单', draft: '改一下权限', open: '.permission-chip' },
  { id: 'menu-effort', label: '思考强度浮层', draft: '调整思考强度', open: '.effort-chip' },
  { id: 'menu-context', label: '添加上下文菜单', draft: '加点上下文', open: '.composer-add-btn' },
  { id: 'menu-ring', label: '上下文占用面板', draft: '看看上下文', open: '.cm-trigger' },
  { id: 'full', label: '完全访问权限', permission: 'full', draft: '删除旧的样式文件' },
  { id: 'compact', label: '紧凑容器（分屏 640px）', width: 640, compact: true, draft: '紧凑容器下的排布' },
  { id: 'tight', label: '极窄容器（480px）', width: 480, compact: true, tight: true, draft: '极窄容器下的排布' },
  { id: 'mobile', label: '手机 390px', width: 390, draft: '手机端两行排布', mobile: true },
]

/**
 * 富渲染目视检查:一段包含公式、SVG 与两种可视化界面的消息。
 *
 * 这几块只在"定稿"后渲染,所以这里全部用 `streaming={false}`;不完整内容的
 * 降级另有 `check-rich-render.mjs` 的断言网,这里看的是真实排版。
 */
function RichPreview() {
  const labels = useMemo(
    () => ({ code: { copyLabel: '复制', copiedLabel: '已复制' }, footnotes: '脚注' }),
    [],
  )
  const [picked, setPicked] = useState<string | null>(null)
  const text = [
    '## 公式',
    '',
    '行内公式 $E = mc^2$ 与积分 $\\int_0^1 x\\,dx = \\frac{1}{2}$ 应与正文同一行。',
    '',
    '$$',
    '\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}',
    '$$',
    '',
    '## SVG',
    '',
    '```svg',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 80">',
    '  <rect x="0" y="0" width="240" height="80" fill="none"/>',
    '  <polyline points="10,70 60,30 110,50 160,15 220,40" fill="none" stroke="#a3a3a3" stroke-width="2"/>',
    '  <circle cx="160" cy="15" r="3" fill="#f5f5f5"/>',
    '</svg>',
    '```',
    '',
    '## 可视化界面',
    '',
    '```denia-ui',
    JSON.stringify({
      title: '发布检查',
      mode: 'static',
      children: [
        {
          kind: 'stats',
          items: [
            { label: '类型检查', value: '通过', tone: 'positive' },
            { label: '单测', value: '513', hint: '0 失败' },
          ],
        },
        { kind: 'progress', label: '验证进度', value: 8, max: 9 },
        { kind: 'table', columns: ['检查', '结果'], rows: [['web 自检', '通过'], ['移动端', '191 项']] },
      ],
    }),
    '```',
    '',
    '```denia-ui',
    JSON.stringify({
      title: '选一个方案',
      mode: 'interactive',
      children: [
        {
          kind: 'choices',
          prompt: '要把界面做成哪一种?',
          options: [
            { label: '静态卡片', value: '静态卡片', detail: '只读呈现' },
            { label: '带交互按钮', value: '带交互按钮', detail: '可回填输入框' },
          ],
        },
      ],
    }),
    '```',
  ].join('\n')
  return (
    <div className="markdown-scope">
      <MarkdownText
        text={text}
        labels={labels}
        features={{ svg: true, visualUi: true }}
        onUiChoose={(value) => setPicked(value)}
      />
      <div data-ui-picked={picked ?? ''} style={{ fontSize: 11, color: 'var(--label-caption)', marginTop: 8 }}>
        最近选择: {picked ?? '(未选择)'}
      </div>
    </div>
  )
}

function App() {
  const openSelectors = useMemo(() => (params.get('open') ?? '').split(',').filter(Boolean), [])
  const only = params.get('only')
  const list = only ? VARIANTS.filter((variant) => only.split(',').includes(variant.id)) : VARIANTS

  useEffect(() => {
    if (openSelectors.length === 0) return
    const timer = window.setTimeout(() => {
      for (const selector of openSelectors) {
        document.querySelector<HTMLElement>(selector)?.click()
      }
    }, 120)
    return () => window.clearTimeout(timer)
  }, [openSelectors])

  return (
    <div style={{ padding: '28px 24px 60px', display: 'flex', flexDirection: 'column', gap: 28, alignItems: 'center' }}>
      {/* 对话内富渲染的目视检查区:公式、SVG 与可视化界面都是"模型输出直接
          变成界面"的入口,只能靠真浏览器确认排版、降级与主题适配。 */}
      <section id="rich-rendering" style={{ width: 860, maxWidth: '100%' }}>
        <div style={{ fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--label-caption)', marginBottom: 8 }}>
          消息内渲染 · LaTeX / SVG / 可视化界面
        </div>
        <div style={{ border: '1px dashed var(--border-l2)', borderRadius: 18, padding: '24px 16px', background: 'var(--bg-base)' }}>
          <RichPreview />
        </div>
      </section>
      {list.map((variant) => (
        <section key={variant.id} style={{ width: variant.width ?? 860, maxWidth: '100%' }}>
          <div style={{ fontSize: 11, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--label-caption)', marginBottom: 8 }}>
            {variant.label}
          </div>
          <div
            style={{
              border: '1px dashed var(--border-l2)',
              borderRadius: 18,
              padding: variant.mobile ? 0 : '24px 16px',
              background: 'var(--bg-base)',
            }}
          >
            <Composer variant={variant} />
          </div>
        </section>
      ))}
    </div>
  )
}

ReactDOM.createRoot(document.getElementById('root')!).render(<App />)

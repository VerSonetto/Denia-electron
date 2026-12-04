/**
 * 收尾轮次的变更卡片。
 *
 * 轮次结束那一刻,对话流需要把"这轮改了什么"讲清楚 —— 这是唯一一处
 * 用户不点任何东西就能拿到的总结。卡片形态:
 * 标题(几个文件) + ±行数 + 可展开的文件列表 + 延迟悬停预览。
 *
 * 三处点击区各司其职,不合并:
 * - 头部整行 → 审查面板(这一轮改动的差异视图);
 * - 文件行   → 同一审查面板,并定位到这份文件;
 * - 文件按钮 → 文件读取面板(这一份文件的当前内容)或所在目录。
 *
 * 单文件与多文件使用同一种文件行,默认都不把 diff 铺进对话流:卡片是
 * 摘要,代码差异属于审查面板。
 *
 * 悬停预览浮层必须 portal 到 body:会话行带 `content-visibility: auto`,
 * 其 paint containment 会把行内绝对定位的浮层整块裁掉。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../i18n'
import type { TurnProducedFile } from '../fold'
import { useFileOpen } from '../fileOpen'
import { useOpenReview } from '../reviewOpen'
import { useTurnChangeRecord } from '../turnChangesStore'
import { openInAppOpen } from '../api'
import { fetchApps } from './OpenInApp'
import { DiffCard, DiffStat } from './DiffCard'
import {
  IconChevronDown,
  IconCode,
  IconFile,
  IconFolder,
  IconImage,
  IconWrite,
} from './icons'

/** 路径的 basename(兼容 / 与 \):卡片里短名与完整路径分别显示。 */
function pathBasename(path: string): string {
  const idx = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return idx < 0 ? path : path.slice(idx + 1)
}

/** 收起态最多列出几个文件,其余以「再显示 N 个文件」收尾。
 *  取 3 是信息密度权衡:再多就只能靠展开才看得全,不如让"改了很多"
 *  这件事更显眼。单文件同样只占这一行,不额外铺开代码。 */
const TURN_DIFF_SHOWN_LIMIT = 3
/** 悬停多久才展开预览;避免鼠标扫过列表时连续弹出代码。 */
const PREVIEW_OPEN_DELAY = 700
/** 指针从文件行移到 portal 浮层必须经过一段空隙,留时间给它走过去。 */
const PREVIEW_CLOSE_DELAY = 220

/** 图片扩展名:产物 chip 用图片 glyph。 */
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif'])

/** 代码/配置扩展名:产物 chip 用代码 glyph;其余扩展名走纸张文件 glyph。 */
const CODE_EXTS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'java', 'kt', 'swift',
  'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'rb', 'php', 'sh', 'bash', 'zsh', 'ps1',
  'json', 'yaml', 'yml', 'toml', 'xml', 'html', 'htm', 'css', 'scss', 'less',
  'sql', 'lua', 'r', 'dart', 'vue', 'svelte', 'proto', 'graphql', 'cmake', 'mk',
])

function fileExtension(path: string): string {
  const name = pathBasename(path)
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/** 后端净变更记录的短标记;旧会话没有 changeKind 时不猜。 */
function changeKindLabel(kind: TurnProducedFile['changeKind']): string | null {
  switch (kind) {
    case 'added': return 'A'
    case 'modified': return 'M'
    case 'deleted': return 'D'
    case 'binary': return 'B'
    case 'tooLarge': return '!'
    default: return null
  }
}

function ProducedFileIcon({ path }: { path: string }) {
  const ext = fileExtension(path)
  if (IMAGE_EXTS.has(ext)) return <IconImage size={12} />
  if (CODE_EXTS.has(ext)) return <IconCode size={12} />
  return <IconFile size={12} />
}

/**
 * 文件所在目录(参数相对路径锚定会话 cwd);绝对路径直接取父目录。
 * 解析不出目录(无 cwd 且相对)返回 null。
 */
function containingDir(path: string, cwd: string | null): string | null {
  const absolute = /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('/') || path.startsWith('\\\\')
    ? path
    : cwd && cwd.trim() !== ''
      ? `${cwd.replace(/[\\/]+$/, '')}/${path}`
      : null
  if (absolute === null) return null
  const idx = Math.max(absolute.lastIndexOf('/'), absolute.lastIndexOf('\\'))
  return idx > 0 ? absolute.slice(0, idx) : null
}

/** 平台文件管理器的应用 id(open-in-app 目录表里的 ShellOpen 条目)。 */
function platformFileManagerId(): string {
  const ua = navigator.userAgent
  if (ua.includes('Mac')) return 'finder'
  if (ua.includes('Win')) return 'explorer'
  return 'filemanager'
}

/**
 * chip 点击:用平台的文件管理器打开文件所在文件夹。open-in-app 端点目前
 * 只收目录,这是现有端点内能达成的最近动作;用默认应用直接打开文件需要
 * 放开端点的文件路径校验。应用表复用 OpenInApp 的模块级探测缓存。
 */
async function openContainingFolder(path: string, cwd: string | null): Promise<void> {
  const dir = containingDir(path, cwd)
  if (dir === null) return
  const apps = await fetchApps()
  const preferred = platformFileManagerId()
  const app = apps.includes(preferred)
    ? preferred
    : (['explorer', 'finder', 'filemanager'] as const).find((id) => apps.includes(id))
  if (app === undefined) return
  await openInAppOpen(app, dir).catch(() => undefined)
}

/**
 * 单个产物的悬停 diff 预览浮层。
 *
 * 走 **portal + fixed**(与 `.turn-usage-card` 同一手法):会话行带
 * `content-visibility: auto`,其 paint containment 会把行内绝对定位的
 * 浮层整块裁掉,所以浮层必须挂到 body 上、落点由 JS 按视口钳制。
 *
 * 只在指针停留后按需渲染 hunk(懒挂载),不是常驻。
 */
function TurnDiffPreview({
  file,
  anchor,
  onPointerEnter,
  onPointerLeave,
  onOpen,
}: {
  file: TurnProducedFile
  /** 定位锚点(文件行):浮层挂载后量它自己的高度,再贴着这行摆。 */
  anchor: HTMLElement | null
  /** 指针进入浮层本体:取消正在进行的关闭计时(见 scheduleClose)。 */
  onPointerEnter: () => void
  /** 指针离开浮层本体:开始关闭计时。 */
  onPointerLeave: () => void
  /** 打开审查面板中的这份文件。 */
  onOpen: () => void
}) {
  const [pos, setPos] = useState<{ left: number; top: number; width: number } | null>(null)
  const ref = useRef<HTMLDivElement | null>(null)

  // 落点必须在浮层挂载**之后**量它自己的高度:挂载前量不到真实高度,
  // 算出来的 top 会把浮层压出屏幕。锚点缺失时(理论上不会,打开时才设)
  // 就停在屏外,等下一次布局再纠正。
  useLayoutEffect(() => {
    const el = ref.current
    if (anchor === null || el === null) return
    const rect = anchor.getBoundingClientRect()
    const width = Math.min(420, window.innerWidth - 16)
    const height = Math.min(300, el.scrollHeight + 36)
    // 优先贴右上;右侧放不下就翻到左侧。上下夹住,不出视口。
    const left = rect.right + 6 + width <= window.innerWidth
      ? rect.right + 6
      : Math.max(8, rect.left - width - 6)
    const top = Math.max(8, Math.min(rect.top, window.innerHeight - height - 8))
    setPos({ left, top, width })
  }, [anchor, file])

  if (file.diffs.length === 0) return null
  return createPortal(
    <div
      ref={ref}
      className="turn-diff-preview"
      role="tooltip"
      style={{
        left: pos?.left ?? -9999,
        top: pos?.top ?? -9999,
        width: pos?.width,
        visibility: pos === null ? 'hidden' : 'visible',
      }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <div className="turn-diff-preview-head">
        <span className="turn-diff-preview-path" title={file.path}>
          {file.path}
        </span>
        <DiffStat added={file.added} removed={file.removed} compact />
      </div>
      <div className="turn-diff-preview-body">
        {file.diffs.map((diff, index) => (
          <DiffCard key={index} diff={diff} hidePath />
        ))}
      </div>
      <button type="button" className="turn-diff-preview-open" onClick={onOpen}>
        {t('turnDiffPreviewOpen')}
      </button>
    </div>,
    document.body,
  )
}

/**
 * 收尾轮次的变更卡片。
 *
 * 一张卡片回答两个问题:**改了几个文件**(+N/−M 行数)和**是哪些文件**
 * (可展开的文件列表)。具体改了什么交给审查面板;单文件也不再在卡片里
 * 铺开代码,避免一段几十行的 diff 把轮次收尾变成第二份工作区。
 *
 * 头部整行可点 → 审查面板;文件行可点 → 同一面板并定位该文件;文件行
 * 右侧的次级按钮才打开当前文件/目录。主次意图分开,但不制造多个竞争
 * 主入口。
 */
export function TurnDiffCard({
  files,
  cwd,
  turn,
  sessionId,
  /** 本轮结局(非正常结束时才传):卡片据此挂一道"这轮没跑完"的标记。 */
  interrupted,
}: {
  files: readonly TurnProducedFile[]
  cwd: string | null
  /** 轮次号:面板标题里用来说"第几轮"。 */
  turn?: number
  /** 会话 id:用于读取后端净变更记录;缺省时只使用工具回退数据。 */
  sessionId?: string
  interrupted?: boolean
}) {
  const openFile = useFileOpen()
  const openReview = useOpenReview()
  const record = useTurnChangeRecord(sessionId ?? null, turn)
  // 有净变更记录时以它为准;旧会话或记录尚未到达时继续用工具推导回退。
  // 记录存在但 files 为空,说明本轮最终没有净变化,不应再显示回退数字。
  const displayFiles = useMemo<readonly TurnProducedFile[]>(() => {
    if (record === null) return files
    return record.files.map((file) => ({
      path: file.path,
      kind: file.kind === 'added' ? 'write' : 'edit',
      changeKind: file.kind,
      added: file.added,
      removed: file.removed,
      diffs: file.hunks,
    }))
  }, [record, files])
  // 打开审查面板时把本轮文件一并交出去:面板据此多一个不依赖 git 的
  // 来源。没有这一步,项目不是仓库时点开就是空面板。
  const showChanges = useCallback(
    (focusPath?: string) => openReview({ files: displayFiles, turn, focusPath }),
    [openReview, displayFiles, turn],
  )
  const [expanded, setExpanded] = useState(false)
  const [preview, setPreview] = useState<{ file: TurnProducedFile; anchor: HTMLElement } | null>(null)
  const openTimer = useRef<number | null>(null)
  const closeTimer = useRef<number | null>(null)

  const cancelOpen = useCallback(() => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current)
      openTimer.current = null
    }
  }, [])
  const cancelClose = useCallback(() => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
  }, [])
  const scheduleClose = useCallback(() => {
    cancelOpen()
    cancelClose()
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null
      setPreview(null)
    }, PREVIEW_CLOSE_DELAY)
  }, [cancelClose, cancelOpen])
  const schedulePreview = useCallback((file: TurnProducedFile, anchor: HTMLElement) => {
    cancelClose()
    cancelOpen()
    openTimer.current = window.setTimeout(() => {
      openTimer.current = null
      setPreview({ file, anchor })
    }, PREVIEW_OPEN_DELAY)
  }, [cancelClose, cancelOpen])

  // 卡片卸载时把两个定时器都清掉:否则会对着已卸载的组件 setState。
  useEffect(() => () => {
    cancelOpen()
    cancelClose()
  }, [cancelClose, cancelOpen])

  if (displayFiles.length === 0) return null

  const added = displayFiles.reduce((sum, file) => sum + file.added, 0)
  const removed = displayFiles.reduce((sum, file) => sum + file.removed, 0)
  const shown = expanded ? displayFiles : displayFiles.slice(0, TURN_DIFF_SHOWN_LIMIT)
  const hidden = displayFiles.length - shown.length
  const title = displayFiles.length === 1
    ? t('turnDiffChangedOne', { name: pathBasename(displayFiles[0]!.path) })
    : t('turnDiffChanged', { count: displayFiles.length })
  const partial = record !== null && (record.status === 'partial' || record.truncated)

  return (
    <div className="turn-diff-card">
      <div className="turn-diff-head">
        {/* 整行可点的透明覆盖层:语义是"这轮改动的全景",落点比一个
            小按钮大得多。标题/统计层不接收指针事件,点击会穿透到它。 */}
        <button
          type="button"
          className="turn-diff-head-hit"
          aria-label={t('turnDiffViewAll')}
          onClick={() => showChanges()}
        />
        <span className="turn-diff-icon" aria-hidden>
          <IconWrite size={13} />
        </span>
        <span className="turn-diff-titles">
          <span className="turn-diff-title" title={displayFiles.length === 1 ? displayFiles[0]!.path : undefined}>
            {title}
            {/* 中断轮次/部分记录:这半句挂在标题末尾而不是单独一行 ——
                结局与变更是同一件事的两面,拆成两行会被读成并列信息。 */}
            {interrupted === true && (
              <span className="turn-diff-partial" title={t('turnDiffPartialHint')}>
                {t('turnDiffPartial')}
              </span>
            )}
            {partial && (
              <span className="turn-diff-partial" title={t('turnDiffCoverageHint')}>
                {t('turnDiffCoveragePartial')}
              </span>
            )}
          </span>
          <span className="turn-diff-sub">
            <DiffStat added={added} removed={removed} />
          </span>
        </span>
        <button
          type="button"
          className="turn-diff-view-btn"
          onClick={(event) => {
            event.stopPropagation()
            showChanges()
          }}
        >
          {t('turnDiffViewChanges')}
        </button>
      </div>

      <div className="turn-diff-list">
        {shown.map((file) => {
          const name = pathBasename(file.path)
          const dir = file.path.slice(0, file.path.length - name.length)
          return (
            <div
              key={file.path}
              className="turn-diff-file"
              onPointerEnter={(event) => {
                // 触屏没有真正的悬停:点击直接进审查,避免预览只能靠长按。
                if (event.pointerType !== 'touch') schedulePreview(file, event.currentTarget)
              }}
              onPointerLeave={scheduleClose}
            >
              <button
                type="button"
                className="turn-diff-file-main"
                title={`${file.path} · ${t('turnDiffViewInReview', { name })}`}
                aria-label={t('turnDiffViewInReview', { name })}
                onClick={(event) => {
                  if (event.ctrlKey || event.metaKey) {
                    openFile(file.path)
                    return
                  }
                  showChanges(file.path)
                }}
              >
                <ProducedFileIcon path={file.path} />
                {changeKindLabel(file.changeKind) !== null && (
                  <span
                    className={`turn-diff-file-kind kind-${file.changeKind}`}
                    aria-hidden
                  >
                    {changeKindLabel(file.changeKind)}
                  </span>
                )}
                <span className="turn-diff-file-path" aria-hidden>
                  {dir.length > 0 && <span className="turn-diff-file-dir">{dir}</span>}
                  <span className="turn-diff-file-name">{name}</span>
                </span>
                <DiffStat added={file.added} removed={file.removed} compact />
              </button>
              {/* 次级入口:主行看差异,这里才是打开当前文件/所在目录。
                  只在悬停或键盘聚焦该行时显形,不和主操作争视线。 */}
              <button
                type="button"
                className="turn-diff-file-action"
                title={t('producedFilesOpenFile', { name })}
                aria-label={t('producedFilesOpenFile', { name })}
                onClick={() => openFile(file.path)}
              >
                <IconFile size={12} />
              </button>
              <button
                type="button"
                className="turn-diff-file-action"
                title={t('producedFilesOpenFolder', { name })}
                aria-label={t('producedFilesOpenFolder', { name })}
                onClick={() => { void openContainingFolder(file.path, cwd) }}
              >
                <IconFolder size={12} />
              </button>
            </div>
          )
        })}
        {hidden > 0 || expanded ? (
          <button
            type="button"
            className={`turn-diff-toggle${expanded ? ' open' : ''}`}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded
              ? t('turnDiffCollapse')
              : t('turnDiffShowMore', { count: hidden })}
            <IconChevronDown size={11} />
          </button>
        ) : null}
      </div>

      {preview !== null && (
        <TurnDiffPreview
          file={preview.file}
          anchor={preview.anchor}
          onPointerEnter={() => {
            cancelClose()
            cancelOpen()
          }}
          onPointerLeave={scheduleClose}
          onOpen={() => showChanges(preview.file.path)}
        />
      )}
    </div>
  )
}

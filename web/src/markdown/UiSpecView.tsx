import { useMemo, useState } from 'react'
import { isInteractiveSpec, parseUiSpec, type UiNode, type UiSpec, type UiTone } from './uiSpec'

/**
 * 把一份 {@link UiSpec} 渲染成受控界面。
 *
 * 这里没有 eval、没有 innerHTML、没有 iframe:每个 `UiNode` 只对应下面写死的
 * 一个组件,模型能表达的"界面"就是这些组件的组合。交互也只有两种出口:
 * - `prompt`:把一段文本填进输入框(用户仍要自己发送);
 * - `value`:把选项值回传(由 owner 决定是填进输入框还是作为下一条消息)。
 * 外链一律 `noopener noreferrer` + 新标签,并且只允许 http(s)。
 */

function toneClass(tone: UiTone | undefined): string {
  return tone === undefined ? '' : ` md-ui-tone-${tone}`
}

function UiChart({ node }: { node: Extract<UiNode, { kind: 'chart' }> }) {
  const max = node.series.reduce((peak, item) => Math.max(peak, Math.abs(item.value)), 0) || 1
  if (node.chart === 'line') {
    // 折线用 SVG 手绘:点数有限(规格里已限 120 个组件),不引入图表库。
    const width = 320
    const height = 96
    const step = node.series.length > 1 ? width / (node.series.length - 1) : 0
    const points = node.series
      .map((item, index) => {
        const x = node.series.length > 1 ? index * step : width / 2
        const y = height - (Math.abs(item.value) / max) * (height - 8) - 4
        return `${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(' ')
    return (
      <figure className="md-ui-chart">
        {node.title && <figcaption>{node.title}</figcaption>}
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={node.title ?? '趋势图'}>
          <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.6" />
        </svg>
        <div className="md-ui-chart-legend">
          {node.series.map((item, index) => (
            <span key={index}>{`${item.label} ${item.value}`}</span>
          ))}
        </div>
      </figure>
    )
  }
  return (
    <figure className="md-ui-chart">
      {node.title && <figcaption>{node.title}</figcaption>}
      <div className="md-ui-bars">
        {node.series.map((item, index) => (
          <div className="md-ui-bar-row" key={index}>
            <span className="md-ui-bar-label">{item.label}</span>
            <span className="md-ui-bar-track">
              <span
                className="md-ui-bar-fill"
                style={{ width: `${Math.round((Math.abs(item.value) / max) * 100)}%` }}
              />
            </span>
            <span className="md-ui-bar-value">{item.value}</span>
          </div>
        ))}
      </div>
    </figure>
  )
}

function UiNodeView({
  node,
  onPrompt,
  onChoose,
}: {
  node: UiNode
  onPrompt?: (text: string) => void
  onChoose?: (value: string) => void
}) {
  switch (node.kind) {
    case 'heading':
      return (
        <div className={`md-ui-heading md-ui-h${node.level}`} role="heading" aria-level={node.level}>
          {node.text}
        </div>
      )
    case 'text':
      return <p className={`md-ui-text${toneClass(node.tone)}`}>{node.text}</p>
    case 'divider':
      return <hr className="md-ui-divider" />
    case 'card':
      return (
        <section className={`md-ui-card${toneClass(node.tone)}`}>
          {node.title && <header className="md-ui-card-title">{node.title}</header>}
          {node.children.map((child, index) => (
            <UiNodeView key={index} node={child} onPrompt={onPrompt} onChoose={onChoose} />
          ))}
        </section>
      )
    case 'list':
      return node.ordered === true ? (
        <ol className="md-ui-list">
          {node.items.map((item, index) => (
            <li key={index} className={item.done === true ? 'done' : undefined}>
              {item.text}
            </li>
          ))}
        </ol>
      ) : (
        <ul className="md-ui-list">
          {node.items.map((item, index) => (
            <li key={index} className={item.done === true ? 'done' : undefined}>
              {item.text}
            </li>
          ))}
        </ul>
      )
    case 'table':
      return (
        <div className="md-ui-table-wrap">
          <table className="md-ui-table">
            <thead>
              <tr>
                {node.columns.map((column, index) => (
                  <th key={index}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {node.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'stats':
      return (
        <div className="md-ui-stats">
          {node.items.map((item, index) => (
            <div className={`md-ui-stat${toneClass(item.tone)}`} key={index}>
              <span className="md-ui-stat-label">{item.label}</span>
              <span className="md-ui-stat-value">{item.value}</span>
              {item.hint && <span className="md-ui-stat-hint">{item.hint}</span>}
            </div>
          ))}
        </div>
      )
    case 'progress': {
      const max = node.max ?? 100
      const percent = Math.max(0, Math.min(100, Math.round((node.value / max) * 100)))
      return (
        <div className={`md-ui-progress${toneClass(node.tone)}`}>
          {node.label && (
            <div className="md-ui-progress-head">
              <span>{node.label}</span>
              <span>{percent}%</span>
            </div>
          )}
          <div
            className="md-ui-progress-track"
            role="progressbar"
            aria-valuenow={node.value}
            aria-valuemin={0}
            aria-valuemax={max}
          >
            <span className="md-ui-progress-fill" style={{ width: `${percent}%` }} />
          </div>
        </div>
      )
    }
    case 'chart':
      return <UiChart node={node} />
    case 'actions':
      return (
        <div className="md-ui-actions">
          {node.items.map((item, index) => (
            <button
              key={index}
              type="button"
              className={`md-ui-action${toneClass(item.tone)}`}
              disabled={onPrompt === undefined && item.action.prompt !== undefined}
              onClick={() => {
                if (item.action.prompt !== undefined) {
                  onPrompt?.(item.action.prompt)
                  return
                }
                if (item.action.href !== undefined) {
                  window.open(item.action.href, '_blank', 'noopener,noreferrer')
                  return
                }
                if (item.action.value !== undefined) onChoose?.(item.action.value)
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )
    case 'choices':
      return <UiChoices node={node} {...(onChoose ? { onChoose } : {})} />
  }
}

/**
 * 选项组:单选状态只影响「哪一项被标为已选」。
 *
 * 单独成组件是因为它持有自己的选中态;放在节点 switch 里会让 `useState`
 * 变成条件 Hook —— 同一位置先后渲染不同类型节点时,React 会因 Hook 数量
 * 变化而抛错。
 */
function UiChoices({
  node,
  onChoose,
}: {
  node: Extract<UiNode, { kind: 'choices' }>
  onChoose?: (value: string) => void
}) {
  const [picked, setPicked] = useState<string | null>(null)
  return (
    <div className="md-ui-choices">
      {node.prompt && <p className="md-ui-text">{node.prompt}</p>}
      <div className="md-ui-choice-list">
        {node.options.map((option, index) => (
          <button
            key={index}
            type="button"
            className={`md-ui-choice${picked === option.value ? ' picked' : ''}`}
            aria-pressed={picked === option.value}
            onClick={() => {
              setPicked(option.value)
              onChoose?.(option.value)
            }}
          >
            <span className="md-ui-choice-label">{option.label}</span>
            {option.detail && <span className="md-ui-choice-detail">{option.detail}</span>}
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * 渲染一份可视化规格。
 * @param spec - 已解析的规格(调用方负责 `parseUiSpec`)。
 * @param onPrompt - 动作要写回输入框时调用;缺省时按钮禁用。
 * @param onChoose - 选项被选中时调用。
 */
export function UiSpecView({
  spec,
  onPrompt,
  onChoose,
}: {
  spec: UiSpec
  onPrompt?: (text: string) => void
  onChoose?: (value: string) => void
}) {
  return (
    <div className={`md-ui${spec.mode === 'interactive' ? ' md-ui-interactive' : ''}`}>
      {spec.title && <div className="md-ui-title">{spec.title}</div>}
      {spec.children.map((node, index) => (
        <UiNodeView key={index} node={node} onPrompt={onPrompt} onChoose={onChoose} />
      ))}
    </div>
  )
}

/** `denia-ui` 围栏的渲染入口:解析失败时交回给调用方按代码块展示。 */
export function UiSpecFence({
  source,
  fallback,
  onPrompt,
  onChoose,
}: {
  source: string
  fallback: React.ReactNode
  onPrompt?: (text: string) => void
  onChoose?: (value: string) => void
}) {
  const spec = useMemo(() => parseUiSpec(source), [source])
  if (spec === null) return <>{fallback}</>
  // 声明为交互式但没有可交互组件:仍按静态界面渲染,不给"假交互"暗示。
  const interactive = isInteractiveSpec(spec)
  return (
    <UiSpecView
      spec={interactive ? spec : { ...spec, mode: 'static' }}
      {...(onPrompt ? { onPrompt } : {})}
      {...(onChoose ? { onChoose } : {})}
    />
  )
}

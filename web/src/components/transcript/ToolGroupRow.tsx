import { useState } from 'react'
import { t } from '../../i18n'
import type { ToolGroupRow as ToolGroupData } from '../../fold'
import { IconChevron, IconGrep, IconTerminal } from '../icons'
import { FollowingBody } from './FollowingBody'
import { ToolRow } from './ToolRow'

/** 连续同类工具的聚合摘要；展开后仍是各自的普通工具行。 */
function groupSummary(row: ToolGroupData): string {
  if (row.group === 'terminal') {
    return t('toolGroupCommandCount', { n: row.tools.length })
  }
  let searches = 0
  let lists = 0
  let files = 0
  for (const tool of row.tools) {
    if (tool.name === 'grep' || tool.name === 'glob') searches += 1
    else if (tool.name === 'ls') lists += 1
    else if (tool.name === 'read_file') files += 1
  }
  const parts: string[] = []
  if (files > 0) parts.push(t('toolGroupFileCount', { n: files }))
  if (searches > 0) parts.push(t('toolGroupSearchCount', { n: searches }))
  if (lists > 0) parts.push(t('toolGroupListCount', { n: lists }))
  return parts.join(', ')
}

export function ToolGroup({ row }: { row: ToolGroupData }) {
  const [open, setOpen] = useState(false)
  const running = row.tools.some((tool) => tool.result === undefined)
  return (
    <div className={`disc-row tool-row tool-group${open ? ' open' : ''}${running ? ' running' : ''}`}>
      <button className="disc-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="glyph">
          {running ? (
            <span className="dot run" />
          ) : row.group === 'terminal' ? (
            <IconTerminal size={14} />
          ) : (
            <IconGrep size={14} />
          )}
        </span>
        <span className="title">
          {row.group === 'terminal' ? t('toolGroupTerminal') : t('toolGroupExplore')}
        </span>
        <span className="sep" />
        <span className="summary">{groupSummary(row)}</span>
        <span className="chev">
          <IconChevron size={12} />
        </span>
      </button>
      {open && (
        /* 分组体本身没有高度上限(历史组展开就是完整列表)。运行中才套上
           与工作步骤组同一档的上限并吸底:这时列表还在长,读者要跟的是
           最新一条;运行结束移除上限,回到原来的静态表现。 */
        <FollowingBody
          className={`disc-body tool-group-children${running ? ' tool-group-running' : ''}`}
          active={running}
          alignOnAttach={running}
        >
          {row.tools.map((tool) => (
            <ToolRow key={tool.callId} node={tool} />
          ))}
        </FollowingBody>
      )}
    </div>
  )
}
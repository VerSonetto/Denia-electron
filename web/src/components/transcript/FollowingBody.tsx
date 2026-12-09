import { createElement, useRef, type ReactNode } from 'react'
import { useFollow } from '../../streaming/useFollow'

/**
 * 内层滚动体的吸底跟随包装。
 *
 * 对话流里会自己长出滚动条的有三个地方:详细模式的思考框、标准模式的
 * 工作步骤组、工具分组模式的分组体。三者的"跟随"必须是一套行为,不能
 * 各写一份参数略有差异的实现 —— 否则同一场对话里,有的框流式时吸底、
 * 有的框停在原地,读起来像跟随坏了。
 *
 * 这里把 `useFollow` 的挂载、选项与滚动容器绑定收在一处,调用方只声明
 * 两件事:
 *
 * - `active`:该组**仍在产出**(流式思考 / 工具未返回 / 组仍在运行)。
 *   生产期心跳全开、预测预留全开;结束后不再主动抢位置。
 * - `alignOnAttach`:容器首次挂载时是否直接对齐到底部。运行中展开 = 看
 *   最新内容,对齐到底;流式结束后手动展开历史 = 从头读,保持在顶部。
 *
 * 触发与停止语义完全沿用 `useFollow`(见 streaming/useFollow 顶部注释):
 * 读者在框内上翻即脱跟,回到底部才恢复;程序写入自己记账,不会被误判成
 * 读者操作。`overflow-anchor` 也由引擎在挂载时关掉,避免浏览器的滚动
 * 锚定和弹簧在同一帧里互相回写。
 */
export function FollowingBody({
  active,
  alignOnAttach = false,
  className,
  children,
  as = 'div',
}: {
  /** 该组是否仍在产出内容(与运行状态一致)。 */
  active: boolean
  /** 挂载时是否对齐到底部;运行中展开为 true,历史展开为 false。 */
  alignOnAttach?: boolean
  className?: string
  children: ReactNode
  /** 滚动容器的标签:思考框保持 `<pre>`,其余用 `<div>`。 */
  as?: 'div' | 'pre'
}) {
  const ref = useRef<HTMLElement | null>(null)
  // 挂载归属跟着 alignOnAttach 走:运行中展开 = 吸底;历史展开 = 视为脱跟,
  // 内容回流(图片、字体、Markdown 重排)不会把读者从顶上拽走 —— 与"结束后
  // 不主动抢读者位置、只有读者回底才恢复"是同一条契约。
  const follow = useFollow(ref, { active, alignOnAttach, stickOnMount: alignOnAttach })
  // createElement 而不是条件 JSX:两个标签共用同一次 hook 调用与同一个
  // setPort,组件树不会因标签不同而多出一个分支实例。
  return createElement(as, { ref: follow.setPort, className }, children)
}

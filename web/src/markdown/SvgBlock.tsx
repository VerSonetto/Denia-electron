import { memo, useMemo } from 'react'
import { sanitizeSvgMarkup } from './svg'

/**
 * 一条消息里的 SVG 图像。
 *
 * 渲染走「清洗后 innerHTML」:白名单重建过的标记里没有脚本、事件属性与外部
 * 引用,所以这里不需要再给 iframe / sandbox 加一层;比起 `img src=data:` 的
 * 好处是能跟随主题背景与文字色,也不会把 base64 再复制一份。
 *
 * 清洗失败(不完整、超限、含非白名单元素)时**不当图像渲染**,而是交回给
 * 调用方按普通文本展示 —— 半截 SVG 在流式期间很常见,渲染成空白比乱码更糟。
 *
 * 外层刻意用 `<span>`:裸 `<svg>` 常出现在段落内部,`<div>` 落在 `<p>` 里是
 * 非法嵌套(React 会警告,浏览器还会把段落提前闭合)。
 */
export const SvgBlock = memo(function SvgBlock({
  source,
  fallback,
}: {
  source: string
  /** 无法渲染时的降级内容(通常是原始文本/代码块)。 */
  fallback: React.ReactNode
}) {
  const markup = useMemo(() => sanitizeSvgMarkup(source), [source])
  if (markup === null) return <>{fallback}</>
  return (
    <span className="md-svg" role="img" aria-label="SVG 图形">
      <span className="md-svg-canvas" dangerouslySetInnerHTML={{ __html: markup }} />
    </span>
  )
})

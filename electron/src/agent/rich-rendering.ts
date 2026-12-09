// 对话内可视化界面的设置与模型侧说明。
//
// 开关存在共享设置文档的 `console` 命名空间(与其它对话外观设置同处),所以
// 桌面与移动两端改同一个值;默认关闭 —— 这是"模型能让你点什么"的能力,
// 应当由用户显式打开。
//
// 只有在开关打开时才把格式说明注入系统提示词:关闭时模型不该被教一种
// 用不上的输出,而且这段文本会进入缓存前缀,不必要时不该占位。

import { loadSettings } from '../config.ts'
import { isRecord } from '../core/util.ts'

export interface RichRenderingSettings {
  /** 把 ```svg 围栏与独立 `<svg>` 片段渲染成图像。 */
  svg: boolean
  /** 渲染模型生成的 ```denia-ui 可视化界面。 */
  visualUi: boolean
}

export const DEFAULT_RICH_RENDERING: RichRenderingSettings = {
  svg: true,
  visualUi: false,
}

export function loadRichRendering(home: string): RichRenderingSettings {
  const section = loadSettings(home)?.['console']
  const raw = isRecord(section) && isRecord(section.richRendering) ? section.richRendering : {}
  return {
    svg: typeof raw.svg === 'boolean' ? raw.svg : DEFAULT_RICH_RENDERING.svg,
    visualUi:
      typeof raw.visualUi === 'boolean' ? raw.visualUi : DEFAULT_RICH_RENDERING.visualUi,
  }
}

/**
 * 模型侧的可视化界面说明。
 *
 * 契约必须写死在提示词里,否则模型只会继续输出 Markdown 表格 —— 它无法从
 * 工具 schema 推断出这个围栏存在。这里强调三件事:只有围栏内是 JSON、
 * 组件白名单有限、关闭时不要尝试。
 */
export const VISUAL_UI_SECTION = `## 对话内界面
用户已允许你在回复里直接画界面。需要比文字/表格更清楚的呈现(参数对比、步骤进度、多个可选方案、指标概览、趋势)时,用 \`\`\`denia-ui 围栏输出一份 JSON 规格;普通问答、解释与代码仍用 Markdown。

规格形状:
- 顶层 \`{ "title"?: string, "mode": "static" | "interactive", "children": [节点] }\`。
- 节点 \`kind\` 只能取:\`heading\`(text, level 2-4)、\`text\`(text, tone?)、\`card\`(title?, tone?, children)、\`list\`(items: 字符串或 {text, done?}, ordered?)、\`table\`(columns, rows)、\`stats\`(items: {label, value, hint?})、\`progress\`(value, max?, label?)、\`chart\`(chart: bar|line, series: {label, value}[])、\`actions\`(items: {label, action})、\`choices\`(prompt?, options: {label, value, detail?}[])、\`divider\`。
- \`tone\` 只能取 \`neutral\` / \`positive\` / \`warning\` / \`danger\`。
- 动作 \`action\` 只能是 \`{"prompt": "填进输入框的文字"}\` 或 \`{"href": "https://..."}\`;选项点击会把 \`value\` 填进输入框。
- 静态呈现用 \`mode: "static"\` 且不要放 \`actions\`/\`choices\`;要让用户挑一个方案时才用 \`interactive\`。

约束:
- 不要输出 HTML、JSX、脚本或样式:渲染器只认上面这些组件,未知字段会让整份规格降级成代码块。
- 一份规格不要超过几十个组件;图表数据点控制在十几项内。
- 规格和结论要一致:界面里出现的数字必须与正文依据相同,不要为了好看编数据。`

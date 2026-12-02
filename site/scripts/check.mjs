// 站点自检:HTML 里用到的 class 是否都有样式、图片是否存在、锚点是否落地。
//   node site/scripts/check.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8')
const js = fs.readFileSync(path.join(root, 'main.js'), 'utf8')

const problems = []
const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const classes = new Set()
for (const match of html.matchAll(/class="([^"]+)"/g)) {
  for (const name of match[1].split(/\s+/)) if (name) classes.add(name)
}
const unstyled = [...classes].filter(
  (name) => !new RegExp(`\\.${escape(name)}(?![\\w-])`).test(css),
)
if (unstyled.length) problems.push(`没有样式的 class: ${unstyled.join(', ')}`)

const ids = new Set()
for (const match of html.matchAll(/\sid="([^"]+)"/g)) ids.add(match[1])
const anchors = new Set()
for (const match of html.matchAll(/href="#([^"]+)"/g)) anchors.add(match[1])
const deadAnchors = [...anchors].filter((anchor) => !ids.has(anchor))
if (deadAnchors.length) problems.push(`锚点没有目标: ${deadAnchors.join(', ')}`)

// data-* 钩子:HTML 声明的主题/截图钩子必须在脚本里被读取过。
for (const hook of [...html.matchAll(/\sdata-([a-z-]+)="/g)].map((m) => m[1])) {
  if (!new RegExp(`data-${hook}\\b|dataset\\.${hook.replace(/-(\w)/g, (_, c) => c.toUpperCase())}`).test(js + css)) {
    problems.push(`脚本没有读取 data-${hook}`)
  }
}

// 资源存在性:src / href 里的相对路径。
const files = [
  ...html.matchAll(/\s(?:src|href)="(\.\/[^"]+)"/g),
  ...html.matchAll(/url\('(\.\/[^']+)'\)/g),
].map((m) => m[1])
for (const file of new Set(files)) {
  const target = path.join(root, decodeURIComponent(file.replace(/^\.\//, '')))
  if (!fs.existsSync(target)) problems.push(`资源不存在: ${file}`)
}

// 无障碍基础:图片 alt、纯图标按钮 aria-label、标题层级。
const images = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0])
for (const image of images) {
  if (!/\salt="/.test(image)) problems.push(`图片缺 alt: ${image.slice(0, 70)}…`)
  if (!/\swidth="/.test(image) || !/\sheight="/.test(image)) {
    problems.push(`图片缺宽高(会撑动布局): ${image.slice(0, 70)}…`)
  }
}
const iconButtons = [...html.matchAll(/<button\b[^>]*>(?:(?!<\/button>)[\s\S])*?<\/button>/g)]
  .filter((m) => !/[一-龥A-Za-z]{2,}/.test(m[0].replace(/<[^>]+>/g, '')))
for (const button of iconButtons) {
  if (!/aria-label=/.test(button[0])) problems.push(`按钮缺可访问名称: ${button[0].slice(0, 80)}`)
}
const headings = [...html.matchAll(/<h([1-6])\b/g)].map((m) => Number(m[1]))
if (headings.filter((level) => level === 1).length !== 1) problems.push('h1 应当恰好一个')
for (let index = 1; index < headings.length; index += 1) {
  if (headings[index] - headings[index - 1] > 1) {
    problems.push(`标题层级跳级: h${headings[index - 1]} → h${headings[index]}`)
  }
}

if (problems.length) {
  console.log(`发现 ${problems.length} 个问题:`)
  for (const problem of problems) console.log(`  - ${problem}`)
  process.exitCode = 1
} else {
  console.log(`站点自检通过: ${classes.size} 个 class、${images.length} 张图、${ids.size} 个 id`)
}

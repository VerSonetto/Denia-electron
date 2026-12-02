// 从控制台的品牌字形导出站点用的独立标记(favicon + 页头标记)。
//   node site/scripts/make-mark.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = fs.readFileSync(path.join(root, '..', 'web', 'src', 'components', 'deniaGlyph.ts'), 'utf8')
// 三个字形轮廓的 d 值;与词标共用同一份路径,标记改一处即可。
const paths = source.match(/'M[^']+'/g).map((quoted) => quoted.slice(1, -1))

if (paths.length !== 3) throw new Error(`字形数量异常: ${paths.length}`)

// 字形本身占 x 124..387、y 128..384,四周各留 12 单位空隙。
const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="112 116 287 280" fill="currentColor">
${paths.map((d) => `  <path d="${d}"/>`).join('\n')}
</svg>
`
fs.writeFileSync(path.join(root, 'assets', 'mark.svg'), mark)

// favicon:深色底 + 白色字形,16px 下也能分辨。
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 287 280">
  <rect x="0" y="0" width="287" height="280" rx="34" fill="#0b0b0c"/>
  <g transform="translate(-112 -116)" fill="#f4f4f2">${paths.map((d) => `<path d="${d}"/>`).join('')}</g>
</svg>
`
fs.writeFileSync(path.join(root, 'favicon.svg'), icon)
console.log('mark.svg + favicon.svg 已写入')

// 一次性缩进修正:权限表格外层新增了 .permission-table-wrap,表体整体缩进一级。
//   node site/scripts/reindent-table.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html')
const source = fs.readFileSync(file, 'utf8')
const open = '              <table class="permission-table">\n'
const close = '\n              </table>\n'
const start = source.indexOf(open)
const end = source.indexOf(close, start)

if (start === -1 || end === -1) throw new Error('找不到权限表格')

const body = source.slice(start + open.length, end)
const indented = body
  .split('\n')
  .map((line) => (line.trim() === '' ? line : `  ${line}`))
  .join('\n')

fs.writeFileSync(file, source.slice(0, start + open.length) + indented + source.slice(end))
console.log('权限表格已缩进')

// 把 .denia-tmp 下的移动端截图转成站点素材(webp)。
//   node site/scripts/pull-mobile.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const tmp = path.join(root, '..', '.denia-tmp')
const shots = path.join(root, 'assets', 'shots')
const require = createRequire(path.join(root, '..', 'electron', 'package.json'))
const patchright = await import(pathToFileURL(require.resolve('@zhizhuodemao/patchright')).href)
const chromium = patchright.chromium ?? patchright.default?.chromium
const EXE = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find((candidate) => fs.existsSync(candidate))

const browser = await chromium.launch({ executablePath: EXE, headless: true })
const page = await browser.newPage()
await page.goto('about:blank')

const jobs = [
  { from: 'welcome-mobile.png', to: 'mobile-welcome.webp' },
  { from: 'welcome-after-dark-2.png', to: 'mobile-dark.webp' },
]
for (const job of jobs) {
  const source = path.join(tmp, job.from)
  if (!fs.existsSync(source)) {
    console.log(`skip ${job.from}`)
    continue
  }
  // 只裁原图本身:移动端截图是竖屏,宽度按 1x 尺寸原样输出。
  const dataUrl = await page.evaluate(async (base64) => {
    const image = new Image()
    image.src = `data:image/png;base64,${base64}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    canvas.getContext('2d').drawImage(image, 0, 0)
    return canvas.toDataURL('image/webp', 0.9)
  }, fs.readFileSync(source).toString('base64'))
  fs.writeFileSync(path.join(shots, job.to), Buffer.from(dataUrl.split(',')[1], 'base64'))
  console.log(`${job.from} -> ${job.to}`)
}
await browser.close()

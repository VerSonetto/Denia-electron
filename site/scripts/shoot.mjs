// 素材流水线:把 shots 目录里的原始截图压成站点用的 webp,或从本地宿主补拍。
//
//   node site/scripts/shoot.mjs            # 压缩全部 png -> webp
//   node site/scripts/shoot.mjs --capture  # 从 http://127.0.0.1:43700 补拍(需先起宿主)
//
// 补拍走本机已安装的 Edge/Chrome(patchright),viewport 1600x1000、dpr 2,
// 与现有截图同口径;截图前把 data-theme 设成目标主题,避免受系统偏好影响。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const shots = path.join(root, 'assets', 'shots')
const require = createRequire(path.join(root, '..', 'electron', 'package.json'))
const patchright = await import(pathToFileURL(require.resolve('@zhizhuodemao/patchright')).href)
const chromium = patchright.chromium ?? patchright.default?.chromium

const EXE =
  process.env.EXE ??
  [
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  ].find((candidate) => fs.existsSync(candidate))

if (!EXE) throw new Error('找不到可用的 Chrome/Edge')

const SESSION = '76a094b2-1eff-4476-aafa-42256728cc0b'
const browser = await chromium.launch({ executablePath: EXE, headless: true })
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })

/** 用 canvas 重采样成 webp:截图源图是 2x,站点只需要 1x 宽。 */
async function toWebp(source, target, width) {
  const base64 = fs.readFileSync(source).toString('base64')
  const dataUrl = await page.evaluate(
    async ({ base64, width }) => {
      const image = new Image()
      image.src = `data:image/png;base64,${base64}`
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = Math.round((image.height / image.width) * width)
      const context = canvas.getContext('2d')
      context.imageSmoothingQuality = 'high'
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/webp', 0.86)
    },
    { base64, width },
  )
  fs.writeFileSync(target, Buffer.from(dataUrl.split(',')[1], 'base64'))
}

async function compressAll() {
  for (const name of fs.readdirSync(shots)) {
    if (!name.endsWith('.png')) continue
    const source = path.join(shots, name)
    const target = path.join(shots, name.replace(/\.png$/, '.webp'))
    await toWebp(source, target, 1600)
    console.log(
      `${name}  ${(fs.statSync(source).size / 1024).toFixed(0)}K -> ${(fs.statSync(target).size / 1024).toFixed(0)}K`,
    )
  }
}

/** 截当前页面;`before` 可以先点一个控件(例如切到轨迹视图)。 */
async function shot(name, { hash = '', theme = 'light', before } = {}) {
  const origin = process.env.ORIGIN ?? 'http://127.0.0.1:43700'
  // 页面挂着 SSE 长连接,`networkidle` 永远不会触发;等首屏渲染就够了。
  await page.goto(`${origin}/#${hash}`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(1600)
  if (before) {
    await page.evaluate(before)
    await page.waitForTimeout(700)
  }
  // 主题要放在最后:控制台设置加载完会按 settings 重写 `data-theme`,先设会被覆盖。
  await page.setViewportSize({ width: 1600, height: 1000 })
  await page.evaluate((value) => {
    document.documentElement.dataset.theme = value
  }, theme)
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(shots, `${name}.png`) })
  console.log(`captured ${name} (${theme})`)
}

async function capture() {
  const trajectory = `(() => {
    const button = [...document.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '轨迹')
    if (button) button.click()
  })()`
  await shot('trajectory-dark', { hash: `s=${SESSION}`, theme: 'dark', before: trajectory })
  await shot('trajectory-light', { hash: `s=${SESSION}`, theme: 'light', before: trajectory })
  await shot('settings-light', { hash: 'settings/models', theme: 'light' })
  await shot('settings-dark', { hash: 'settings/models', theme: 'dark' })
}

try {
  if (process.argv.includes('--capture')) await capture()
  else await compressAll()
} finally {
  await browser.close()
}

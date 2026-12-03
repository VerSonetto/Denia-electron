const pet = document.getElementById('pet')
const portrait = pet.querySelector('img')
const bridge = window.deniaPet
const zh = navigator.language.startsWith('zh')
document.documentElement.lang = zh ? 'zh-CN' : 'en'
let artwork = null
function setPreset(value) {
  artwork = value && typeof value === 'object' ? value : null
  const whale = value === 'moontide'
  pet.dataset.preset = artwork?.id ?? (whale ? 'moontide' : 'inkling')
  pet.dataset.style = artwork?.style ?? (whale ? 'smooth' : 'pixel')
  const name = artwork ? (artwork.id === 'lantern-snail' && !zh ? 'Lantern Snail' : artwork.name)
    : whale ? (zh ? '月汐' : 'Moontide') : (zh ? '墨团' : 'Inkling')
  pet.setAttribute('aria-label', zh ? '摸摸' + name : 'Pet ' + name)
  document.title = name + ' · Denia'
  changeMood('idle')
}
let timer, pointer
let suppressClick = false

function changeMood(mood) {
  clearTimeout(timer)
  pet.dataset.mood = mood
  const preset = pet.dataset.preset
  const pose = mood === 'happy' || mood === 'asleep' ? mood : 'idle'
  const expression = preset === 'moontide' && pose !== 'idle' ? '#' + pose : ''
  const src = artwork ? artwork.images[pose] : preset + '.svg' + expression
  if (portrait.getAttribute('src') !== src) portrait.src = src
  if (mood === 'idle') timer = setTimeout(() => changeMood('asleep'), 45000)
  if (mood === 'happy') timer = setTimeout(() => changeMood('idle'), 950)
}

pet.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || !event.isPrimary || pointer) return
  pointer = { id: event.pointerId, x: event.screenX, y: event.screenY }
  suppressClick = false
  pet.setPointerCapture(event.pointerId)
  clearTimeout(timer)
  bridge?.beginDrag()
})
pet.addEventListener('pointermove', (event) => {
  if (pointer?.id !== event.pointerId) return
  if (!suppressClick && Math.hypot(event.screenX - pointer.x, event.screenY - pointer.y) < 4) return
  if (!suppressClick) changeMood('carried')
  suppressClick = true
  bridge?.drag()
})
function release(event) {
  if (pointer?.id !== event.pointerId) return
  pointer = undefined
  bridge?.endDrag()
  changeMood('idle')
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) pet.addEventListener(type, release)
pet.addEventListener('click', (event) => {
  if (event.detail === 0 || !suppressClick) changeMood('happy')
})
pet.addEventListener('contextmenu', (event) => {
  event.preventDefault()
  bridge?.showMenu()
})
setPreset(new URLSearchParams(location.search).get('preset'))
bridge?.onPreset(setPreset)

const bubble = document.getElementById('notice')
const phrases = zh
  ? { done: '本轮完成了', failed: '本轮未完成', approval: '等你确认', question: '等你回答' }
  : { done: 'Turn complete', failed: 'Turn unfinished', approval: 'Approval needed', question: 'Reply needed' }
let activeToken, dismissTimer
function clearNotice() {
  clearTimeout(dismissTimer)
  activeToken = undefined
  bubble.hidden = true
  bubble.textContent = ''
}
bridge?.onNotice((notice) => {
  clearNotice()
  if (!notice) return
  activeToken = notice.token
  const message = phrases[notice.kind]
  bubble.textContent = message
  bubble.dataset.kind = notice.kind
  bubble.title = zh ? '打开对应会话' : 'Open conversation'
  bubble.hidden = false
  if (!pointer) changeMood(notice.kind === 'done' ? 'happy' : 'idle')
  dismissTimer = setTimeout(clearNotice, 12000)
})
bubble.addEventListener('click', () => {
  if (activeToken !== undefined) bridge.openNotice(activeToken)
  clearNotice()
})

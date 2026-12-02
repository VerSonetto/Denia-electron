/**
 * 站点交互。没有构建步骤,直接由浏览器加载。
 *
 * 约定:
 * - 主题偏好存 localStorage;没存过就跟随系统(CSS 里已经处理了默认值)。
 * - 所有动效只在 `prefers-reduced-motion: no-preference` 下开启,滚动显现用
 *   IntersectionObserver,不监听 scroll 事件里的布局读取。
 */
;(() => {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  const root = document.documentElement

  /* ---------------- 主题 ---------------- */

  const THEMES = [
    { value: 'system', label: '跟随系统' },
    { value: 'light', label: '浅色' },
    { value: 'dark', label: '深色' },
  ]
  const stored = localStorage.getItem('denia-site-theme')
  let theme = THEMES.some((item) => item.value === stored) ? stored : 'system'

  /* 截图跟随主题:同一屏在两套主题下各拍一张,站点切主题时产品截图一起换,
     不至于白底图压在深色页上。索引 0 是浅色,1 是深色。 */
  const SHOTS = {
    conversation: ['./assets/shots/conversation.webp', './assets/shots/conversation-dark.webp'],
    trajectory: ['./assets/shots/trajectory-light.webp', './assets/shots/trajectory-dark.webp'],
    welcome: ['./assets/shots/welcome.webp', './assets/shots/welcome-dark.webp'],
    settings: ['./assets/shots/settings-light.webp', './assets/shots/settings-dark.webp'],
  }
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)')
  const syncShots = () => {
    const dark = theme === 'dark' || (theme === 'system' && prefersDark.matches)
    for (const frame of document.querySelectorAll('[data-shot]')) {
      const pair = SHOTS[frame.dataset.shot]
      const image = frame.querySelector('img')
      if (!pair || !image) continue
      const next = pair[dark ? 1 : 0]
      if (image.getAttribute('src') !== next) image.setAttribute('src', next)
    }
  }

  const applyTheme = () => {
    if (theme === 'system') delete root.dataset.theme
    else root.dataset.theme = theme
    syncShots()
    const toggle = document.getElementById('theme-toggle')
    if (!toggle) return
    const current = THEMES.find((item) => item.value === theme)
    toggle.querySelector('.theme-toggle-label').textContent = current.label
    // 三态按钮用 aria-pressed 表示"与系统不同",读屏用户也能听出当前档位。
    toggle.setAttribute('aria-pressed', theme === 'system' ? 'false' : 'true')
    toggle.dataset.theme = theme
  }
  const themeToggle = document.getElementById('theme-toggle')
  if (themeToggle) {
    themeToggle.addEventListener('click', () => {
      const index = THEMES.findIndex((item) => item.value === theme)
      theme = THEMES[(index + 1) % THEMES.length].value
      if (theme === 'system') localStorage.removeItem('denia-site-theme')
      else localStorage.setItem('denia-site-theme', theme)
      applyTheme()
    })
  }
  applyTheme()
  // 跟随系统时,系统切换主题也要跟上。
  prefersDark.addEventListener('change', syncShots)

  /* ---------------- 移动端导航 ---------------- */

  const navToggle = document.getElementById('nav-toggle')
  const mobileNav = document.getElementById('mobile-nav')
  const setNavOpen = (open) => {
    if (!navToggle || !mobileNav) return
    navToggle.setAttribute('aria-expanded', String(open))
    navToggle.querySelector('.visually-hidden').textContent = open ? '收起导航' : '展开导航'
    mobileNav.hidden = !open
    document.body.classList.toggle('nav-open', open)
  }
  if (navToggle && mobileNav) {
    navToggle.addEventListener('click', () => {
      setNavOpen(navToggle.getAttribute('aria-expanded') !== 'true')
    })
    // 选中条目后收起;键盘 Esc 也要能退出。
    mobileNav.addEventListener('click', (event) => {
      if (event.target.closest('a')) setNavOpen(false)
    })
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && navToggle.getAttribute('aria-expanded') === 'true') {
        setNavOpen(false)
        navToggle.focus()
      }
    })
    // 窗口变宽后不再需要浮层,重置状态避免残留 aria-expanded。
    const wide = window.matchMedia('(min-width: 961px)')
    wide.addEventListener('change', (event) => {
      if (event.matches) setNavOpen(false)
    })
  }

  /* ---------------- 复制命令 ---------------- */

  for (const button of document.querySelectorAll('[data-copy]')) {
    const original = button.textContent.trim()
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(button.dataset.copy)
      } catch {
        // 剪贴板被拒(非安全上下文/无权限)时退回选区复制,并把结果说出来。
        const pre = button.closest('.install-code')?.querySelector('pre')
        if (!pre) return
        const range = document.createRange()
        range.selectNodeContents(pre)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(range)
        button.textContent = '已选中'
        setTimeout(() => {
          button.textContent = original
        }, 1600)
        return
      }
      button.textContent = '已复制'
      setTimeout(() => {
        button.textContent = original
      }, 1600)
    })
  }

  /* ---------------- 滚动显现 ---------------- */

  const revealables = document.querySelectorAll(
    '.section-head, .pillar, .permission-layout, .gallery-item, .detail-list li, .remote-points li, .install-copy, .install-code, .phone-frame',
  )
  if (!reduced.matches && 'IntersectionObserver' in window) {
    for (const element of revealables) element.classList.add('reveal')
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue
          entry.target.classList.add('reveal-in')
          observer.unobserve(entry.target)
        }
      },
      { rootMargin: '0px 0px -12% 0px', threshold: 0.08 },
    )
    for (const element of revealables) observer.observe(element)
  }

  /* ---------------- 当前章节高亮 ---------------- */

  const navLinks = [...document.querySelectorAll('.site-nav a')]
  const sections = navLinks
    .map((link) => document.querySelector(link.getAttribute('href')))
    .filter(Boolean)
  if (navLinks.length && sections.length && 'IntersectionObserver' in window) {
    const active = new Map()
    const mark = () => {
      for (const link of navLinks) {
        const on = active.get(link.getAttribute('href')) === true
        link.classList.toggle('is-active', on)
        if (on) link.setAttribute('aria-current', 'true')
        else link.removeAttribute('aria-current')
      }
    }
    const watcher = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) active.set(`#${entry.target.id}`, entry.isIntersecting)
        mark()
      },
      { rootMargin: '-45% 0px -50% 0px' },
    )
    for (const section of sections) watcher.observe(section)
  }

  /* ---------------- 页头投影 ---------------- */

  const header = document.getElementById('site-header')
  if (header && 'IntersectionObserver' in window) {
    // 观察 hero 的占位元素,而不是监听 scroll;避免每帧读 scrollY。
    const sentinel = document.createElement('div')
    sentinel.setAttribute('aria-hidden', 'true')
    sentinel.style.cssText = 'position:absolute;top:0;left:0;width:1px;height:1px'
    document.querySelector('#top')?.prepend(sentinel)
    new IntersectionObserver(
      ([entry]) => header.classList.toggle('is-stuck', !entry.isIntersecting),
      { threshold: 0 },
    ).observe(sentinel)
  }
})()

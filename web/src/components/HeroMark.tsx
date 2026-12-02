import { useEffect, useState, type CSSProperties } from 'react'

/**
 * 欢迎页的像素词标:用点阵重新画一遍 DENIA,而不是复用侧栏的矢量词标。
 * 5×7 的字母、字母间留一列空格;`#` 是点亮像素,`.` 是空格。
 */
const WORD = 'DENIA'
const LETTER_WIDTH = 5
const LETTER_GAP = 1
const ROWS = 7
const COLUMNS = WORD.length * LETTER_WIDTH + (WORD.length - 1) * LETTER_GAP

const GLYPHS: Record<string, readonly string[]> = {
  D: ['####.', '#...#', '#...#', '#...#', '#...#', '#...#', '####.'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  N: ['#...#', '##..#', '##..#', '#.#.#', '#..##', '#..##', '#...#'],
  I: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '#####'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
}

const PIXELS: { x: number; y: number }[] = []
for (let letter = 0; letter < WORD.length; letter++) {
  const glyph = GLYPHS[WORD[letter]]
  glyph.forEach((row, y) => {
    [...row].forEach((cell, x) => {
      if (cell === '#') PIXELS.push({ x: letter * (LETTER_WIDTH + LETTER_GAP) + x, y })
    })
  })
}

const CENTER_X = (COLUMNS - 1) / 2
const CENTER_Y = (ROWS - 1) / 2
const CELL = 8
const BALL_RADIUS = 46
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))

/**
 * 每颗像素同时有一条“球面初始位置”和一条“飞行中段”轨迹。
 * 球用黄金角螺旋铺满圆盘,再按半径给 z 值决定大小/亮度,
 * 投影出来就是一个有前后层次的粒子球。
 */
const PARTICLES = PIXELS.map(({ x, y }, index) => {
  const finalX = (x - CENTER_X) * CELL
  const finalY = (y - CENTER_Y) * CELL
  const spread = Math.sqrt((index + 0.5) / PIXELS.length)
  const radius = spread * BALL_RADIUS
  const angle = index * GOLDEN_ANGLE
  const ballX = Math.cos(angle) * radius
  const ballY = Math.sin(angle) * radius
  const dx = ballX - finalX
  const dy = ballY - finalY
  const distance = Math.hypot(dx, dy) || 1
  // 飞行中段往法线方向偏一点,避免所有粒子都走直线。
  const arc = (index % 2 ? 1 : -1) * (7 + (index % 6) * 2)
  const depth = Math.sqrt(Math.max(0, 1 - spread * spread))
  return {
    x,
    y,
    dx,
    dy,
    midX: dx * 0.42 - (dy / distance) * arc,
    midY: dy * 0.42 + (dx / distance) * arc,
    startScale: 0.5 + depth * 0.6,
    startOpacity: 0.3 + depth * 0.7,
    delay: -(index * 6),
    // 负数延迟:落位后统一开启动画时,每颗像素已经处在波形的不同相位。
    idleDelay: -((x * 70 + y * 35) % 4600),
    z: Math.round(depth * 100),
  }
})

type PixelStyle = CSSProperties & {
  '--pixel-dx': string
  '--pixel-dy': string
  '--pixel-mid-x': string
  '--pixel-mid-y': string
  '--pixel-start-scale': string
  '--pixel-start-opacity': string
  '--pixel-delay': string
  '--pixel-idle-delay': string
}

export function HeroMark() {
  const [idle, setIdle] = useState(false)

  useEffect(() => {
    // 入场动画最长 2.6s;等所有粒子落位后再启动常驻波形,避免两套
    // transform 在飞行途中叠在一起。
    const timer = window.setTimeout(() => setIdle(true), 2650)
    return () => window.clearTimeout(timer)
  }, [])

  return (
    <div className="hero-mark" aria-hidden="true">
      <div
        className={`hero-mark-grid${idle ? ' is-idle' : ''}`}
        style={{
          gridTemplateColumns: `repeat(${COLUMNS}, var(--hero-dot))`,
          gridTemplateRows: `repeat(${ROWS}, var(--hero-dot))`,
        }}
      >
        {PARTICLES.map((particle) => {
          const style: PixelStyle = {
            gridColumn: particle.x + 1,
            gridRow: particle.y + 1,
            '--pixel-dx': `${particle.dx}px`,
            '--pixel-dy': `${particle.dy}px`,
            '--pixel-mid-x': `${particle.midX}px`,
            '--pixel-mid-y': `${particle.midY}px`,
            '--pixel-start-scale': `${particle.startScale}`,
            '--pixel-start-opacity': `${particle.startOpacity}`,
            '--pixel-delay': `${particle.delay}ms`,
            '--pixel-idle-delay': `${particle.idleDelay}ms`,
            zIndex: particle.z,
          }
          return (
            <span key={`${particle.x}:${particle.y}`} className="hero-pixel" style={style}>
              <span className="hero-pixel-dot" />
            </span>
          )
        })}
      </div>
    </div>
  )
}

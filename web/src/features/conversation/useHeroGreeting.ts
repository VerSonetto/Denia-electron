import { useEffect, useState } from 'react'

export type HeroGreetingKey =
  | 'heroGreetingMorning'
  | 'heroGreetingAfternoon'
  | 'heroGreetingEvening'
  | 'heroGreetingNight'

function greetingForHour(hour: number): HeroGreetingKey {
  if (hour >= 5 && hour < 12) return 'heroGreetingMorning'
  if (hour >= 12 && hour < 18) return 'heroGreetingAfternoon'
  if (hour >= 18 && hour < 23) return 'heroGreetingEvening'
  return 'heroGreetingNight'
}

/**
 * 按本机时间给欢迎页选问候语。每分钟对齐一次,并在窗口重新获得焦点时
 * 立即校正,避免后台挂了一夜后还停在“晚上好”。
 */
export function useHeroGreeting(): HeroGreetingKey {
  const [hour, setHour] = useState(() => new Date().getHours())

  useEffect(() => {
    const sync = () => {
      const next = new Date().getHours()
      setHour((current) => (current === next ? current : next))
    }
    const timer = window.setInterval(sync, 60_000)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [])

  return greetingForHour(hour)
}

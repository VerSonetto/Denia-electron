type ChimeKind = 'done' | 'failed' | 'approval' | 'question'

let audio: AudioContext | null = null

function chime(kind: ChimeKind): void {
  if (typeof window.AudioContext !== 'function') return
  audio ??= new AudioContext()
  if (audio.state === 'suspended') void audio.resume()
  const now = audio.currentTime
  const notes = kind === 'done'
    ? [[659.25, 0, 0.16], [987.77, 0.11, 0.22]]
    : kind === 'failed'
      ? [[392, 0, 0.18], [261.63, 0.14, 0.26]]
      : [[783.99, 0, 0.12], [1046.5, 0.1, 0.18]]
  for (const [frequency, offset, duration] of notes) {
    const oscillator = audio.createOscillator()
    const gain = audio.createGain()
    oscillator.type = 'triangle'
    oscillator.frequency.value = frequency
    gain.gain.setValueAtTime(0.0001, now + offset)
    gain.gain.exponentialRampToValueAtTime(0.035, now + offset + 0.012)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + duration)
    oscillator.connect(gain).connect(audio.destination)
    oscillator.start(now + offset)
    oscillator.stop(now + offset + duration + 0.02)
  }
}

let currentChime = chime

export function playNotificationChime(kind: ChimeKind): void {
  currentChime(kind)
}
if (import.meta.hot) {
  import.meta.hot.accept((next) => {
    if (next) currentChime = next.playNotificationChime
  })
}

/** Returns the unsubscribe function; a plain browser has no desktop bridge. */
export function installNotificationChimes(): () => void {
  return window.deniaDesktop?.notifications?.onChime((kind) => currentChime(kind)) ?? (() => {})
}

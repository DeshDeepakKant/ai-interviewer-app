import { useEffect, useState } from 'react'
import { loudness, TICK_MS } from './speech'

const BARS = 14
/** The range that is worth showing: a quiet room at the bottom, a loud voice at the top. */
const QUIET_DB = -50
const LOUD_DB = -12

/** How loud the microphone is, as it is now. Decoration: always say the state in words beside it. */
export function LevelMeter({
  analyser,
  onLevel,
  className = 'h-5',
}: {
  /** Null while nothing is being listened to. */
  analyser: AnalyserNode | null
  /** Called with each measurement, from 0 to 1. */
  onLevel?: (level: number) => void
  className?: string
}) {
  const [level, setLevel] = useState(0)
  useEffect(() => {
    if (!analyser) return
    const samples = new Float32Array(analyser.fftSize)
    const timer = setInterval(() => {
      analyser.getFloatTimeDomainData(samples)
      const now = loudness(samples)
      setLevel(now)
      onLevel?.(now)
    }, TICK_MS)
    return () => {
      clearInterval(timer)
      setLevel(0)
    }
  }, [analyser, onLevel])
  const lit = Math.round(share(level) * BARS)
  return (
    <span aria-hidden="true" className={`flex items-stretch gap-[3px] ${className}`}>
      {Array.from({ length: BARS }, (_, bar) => (
        <span
          key={bar}
          className={`w-1 rounded-full ${analyser && bar < lit ? 'bg-pen' : 'bg-rule'}`}
        />
      ))}
    </span>
  )
}

function share(level: number): number {
  if (level <= 0) return 0
  const decibels = 20 * Math.log10(level)
  return Math.min(1, Math.max(0, (decibels - QUIET_DB) / (LOUD_DB - QUIET_DB)))
}

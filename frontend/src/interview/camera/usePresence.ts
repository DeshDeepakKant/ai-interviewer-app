import { useEffect, useState, type RefObject } from 'react'
import { loadFaceCounter } from './faceCounter'

export type Presence = 'checking' | 'present' | 'away' | 'several' | 'unknown'

const CHECK_MS = 1000
/** A glance away or one missed frame is not absence: it takes this many checks in a row. */
const AWAY_CHECKS = 3

/** Looks at the video once a second and says who is in front of the camera. */
export function usePresence(video: RefObject<HTMLVideoElement | null>, on: boolean): Presence {
  const [presence, setPresence] = useState<Presence>('checking')
  useEffect(() => {
    if (!on) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let misses = 0
    const run = async () => {
      const count = await loadFaceCounter()
      const check = async () => {
        const element = video.current
        // A frame is there to look at once the video has a size
        if (element && element.videoWidth > 0) {
          const faces = await count(element)
          if (stopped) return
          misses = faces === 0 ? misses + 1 : 0
          if (faces > 1) setPresence('several')
          else if (faces === 1) setPresence('present')
          else if (misses >= AWAY_CHECKS) setPresence('away')
        }
        if (!stopped) timer = setTimeout(() => void check().catch(failed), CHECK_MS)
      }
      if (!stopped) await check()
    }
    const failed = () => {
      if (!stopped) setPresence('unknown')
    }
    void run().catch(failed)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [video, on])
  return presence
}

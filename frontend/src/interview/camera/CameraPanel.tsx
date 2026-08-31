import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '../../components/Button'
import { usePresence, type Presence } from './usePresence'

type Camera = 'starting' | 'on' | 'off'

const MESSAGES: Record<Presence, string> = {
  checking: 'Looking for you…',
  present: 'You are on camera',
  away: 'You are not in view',
  several: 'More than one person is in view',
  unknown: 'The camera is on. Presence cannot be checked in this browser.',
}

/**
 * The candidate's own camera, in a corner. It is a mirror with a presence check: nothing is
 * recorded or sent anywhere, and nothing about it affects the interview or its scores.
 */
export function CameraPanel() {
  const video = useRef<HTMLVideoElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const [camera, setCamera] = useState<Camera>('starting')
  const [attempt, setAttempt] = useState(0)
  const presence = usePresence(video, camera === 'on')

  useEffect(() => {
    let stopped = false
    const start = async () => {
      try {
        const media = await navigator.mediaDevices.getUserMedia({
          video: { width: 320, height: 240, facingMode: 'user' },
        })
        if (stopped) return release(media)
        stream.current = media
        if (video.current) video.current.srcObject = media
        setCamera('on')
      } catch {
        if (!stopped) setCamera('off')
      }
    }
    void start()
    return () => {
      stopped = true
      if (stream.current) release(stream.current)
      stream.current = null
    }
  }, [attempt])

  const retry = useCallback(() => {
    setCamera('starting')
    setAttempt((count) => count + 1)
  }, [])

  const warn = camera === 'on' && (presence === 'away' || presence === 'several')
  return (
    <aside
      aria-label="Your camera"
      className={`sheet fixed right-3 bottom-3 z-20 w-36 overflow-hidden border sm:w-52 ${warn ? 'border-caution' : 'border-edge'}`}
    >
      <video
        ref={video}
        autoPlay
        muted
        playsInline
        className={`aspect-4/3 w-full -scale-x-100 object-cover ${camera === 'on' ? '' : 'hidden'}`}
      />
      <div className="space-y-2 px-3 py-2 text-xs">
        <p role="status" className={warn ? 'font-[600]' : ''}>
          {camera === 'on'
            ? MESSAGES[presence]
            : camera === 'starting'
              ? 'Waiting for the camera. Allow it if your browser asks.'
              : 'The camera is off. You can carry on without it.'}
        </p>
        {camera === 'off' && <Button onClick={retry}>Try the camera</Button>}
        <p className="text-muted">Stays on your device. Not recorded.</p>
      </div>
    </aside>
  )
}

function release(media: MediaStream): void {
  for (const track of media.getTracks()) track.stop()
}

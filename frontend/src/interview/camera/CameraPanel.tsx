import { VideoOff } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '../../components/Button'
import { openCamera, release } from '../devices'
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
 * The candidate's own camera, as a small tile. It is a mirror with a presence check: nothing is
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
        const media = await openCamera()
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
    <aside aria-label="Your camera" className="w-28 shrink-0 text-xs sm:w-44 lg:w-36 xl:w-44">
      <div
        className={`relative aspect-4/3 overflow-hidden rounded-inset border bg-raised ${warn ? 'border-caution' : 'border-rule'}`}
      >
        <video
          ref={video}
          autoPlay
          muted
          playsInline
          className={`size-full -scale-x-100 object-cover ${camera === 'on' ? '' : 'hidden'}`}
        />
        {camera === 'off' && (
          <VideoOff
            aria-hidden="true"
            className="absolute inset-0 m-auto size-6 text-muted"
          />
        )}
      </div>
      <p
        role="status"
        className={`mt-1.5 ${warn ? 'w-fit rounded-chip bg-caution-wash px-1.5 py-0.5 font-[600] text-caution' : ''}`}
      >
        {camera === 'on'
          ? MESSAGES[presence]
          : camera === 'starting'
            ? 'Waiting for the camera. Allow it if your browser asks.'
            : 'The camera is off. You can carry on without it.'}
      </p>
      {camera === 'off' ? (
        <Button size="sm" className="mt-1.5" onClick={retry}>
          Try the camera
        </Button>
      ) : (
        <p className="mt-0.5 text-muted">Only you see this. Not recorded.</p>
      )}
    </aside>
  )
}

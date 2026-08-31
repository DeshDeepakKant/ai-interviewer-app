import { useCallback, useEffect, useRef, useState } from 'react'
import { Speaker, type VoicePhase } from './speaker'

const KEY = 'ai-interviewer.voice'

/** The interviewer's voice. Everything it says is on the screen too. */
export function useVoice(server: boolean) {
  const [phase, setPhase] = useState<VoicePhase>('silent')
  const [failed, setFailed] = useState(false)
  const [on, setOn] = useState(() => localStorage.getItem(KEY) !== 'off')
  const speaker = useRef<Speaker | null>(null)
  const latest = useRef({ server, on })

  useEffect(() => {
    latest.current = { server, on }
  })
  useEffect(() => {
    const current = new Speaker({
      server: () => latest.current.server,
      onPhase: setPhase,
      onFailed: setFailed,
    })
    speaker.current = current
    return () => current.close()
  }, [])

  /** Says this after whatever is being said, unless the voice is switched off. */
  const say = useCallback((...texts: string[]) => {
    if (latest.current.on) speaker.current?.say(texts)
  }, [])
  const stop = useCallback(() => speaker.current?.stop(), [])
  const resume = useCallback(() => speaker.current?.resume(), [])
  /** Says this now, because somebody asked for it. */
  const read = useCallback((...texts: string[]) => {
    speaker.current?.stop()
    speaker.current?.say(texts)
  }, [])
  const toggle = useCallback(() => {
    const next = !latest.current.on
    if (next) localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, 'off')
    if (!next) speaker.current?.stop()
    setOn(next)
  }, [])

  return {
    phase,
    busy: phase === 'loading' || phase === 'speaking',
    /** It should work, but did not. */
    failed: server && failed,
    /** False when neither the server nor the browser has a voice. */
    available: server || !failed,
    on,
    say,
    read,
    stop,
    resume,
    toggle,
  }
}

export type Voice = ReturnType<typeof useVoice>

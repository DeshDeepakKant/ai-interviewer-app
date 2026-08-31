import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError } from '../api/errors'
import { createSpeechDetector, TICK_MS } from './speech'
import { transcribe } from './voiceApi'

/** Recordings are cut here even without a pause. */
const MAX_SEGMENT_MS = 55_000
/** A recording that has heard nothing for this long is thrown away and started again. */
const IDLE_SEGMENT_MS = 20_000
/** The server takes recordings up to 10 MB. */
const MAX_AUDIO_BYTES = 10 * 1024 * 1024
const BITS_PER_SECOND = 64_000
// Formats the server accepts, best first. Browsers differ: Safari records only MP4.
const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']

export type MicPhase = 'off' | 'starting' | 'listening' | 'speaking'

interface Options {
  /** Voice is offered at all. */
  enabled: boolean
  /** The question being answered. Words heard for one question never reach another. */
  turnId: string | null
  /** False while there is nothing to answer, or while the question is being read out. */
  listening: boolean
  onHeard: (text: string, confidence: number | null) => void
  /** A long silence after speaking: the answer may be finished. */
  onDone: () => void
}

interface Mic {
  stream: MediaStream
  analyser: AnalyserNode
  mimeType: string
}

/**
 * Answering by voice without pressing anything: the microphone stays on, notices when the
 * candidate starts and stops speaking, and writes down each stretch of speech at its pauses.
 */
export function useHandsFree(options: Options) {
  const { enabled, turnId, listening } = options
  const [wanted, setWanted] = useState(true)
  const [mic, setMic] = useState<Mic | null>(null)
  const [speaking, setSpeaking] = useState(false)
  const [pending, setPending] = useState(0)
  const [heardNothing, setHeardNothing] = useState(false)
  const [problem, setProblem] = useState<unknown>(null)
  // Kept after a failure that may pass, so a long answer need not be spoken again
  const [unsent, setUnsent] = useState<{ audio: Blob; turnId: string | null } | null>(null)
  const latest = useRef(options)
  const mounted = useRef(true)
  // One after another, so the words arrive in the order they were said
  const queue = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    latest.current = options
  })
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const send = useCallback((audio: Blob, forTurn: string | null) => {
    setPending((count) => count + 1)
    queue.current = queue.current.then(async () => {
      try {
        // Words for a question that has been left behind are dropped
        if (!mounted.current || latest.current.turnId !== forTurn) return
        setProblem(null)
        setUnsent(null)
        if (audio.size > MAX_AUDIO_BYTES) throw new Error('That recording is too large to send.')
        const { text, confidence } = await transcribe(audio, audio.type)
        if (!mounted.current || latest.current.turnId !== forTurn) return
        setHeardNothing(!text.trim())
        if (text.trim()) latest.current.onHeard(text, confidence)
      } catch (error) {
        setProblem(error)
        if (mayPass(error)) setUnsent({ audio, turnId: forTurn })
      } finally {
        setPending((count) => count - 1)
      }
    })
  }, [])

  // The microphone is held for as long as it is switched on
  useEffect(() => {
    if (!enabled || !wanted) return
    let stopped = false
    let stream: MediaStream | null = null
    let context: AudioContext | null = null
    const release = () => {
      stream?.getTracks().forEach((track) => track.stop())
      if (context && context.state !== 'closed') void context.close()
    }
    const fail = (message: string) => {
      release()
      setProblem(message)
      setWanted(false)
    }
    const open = async () => {
      const mimeType =
        typeof MediaRecorder !== 'undefined' && 'mediaDevices' in navigator
          ? TYPES.find((type) => MediaRecorder.isTypeSupported(type))
          : undefined
      if (!mimeType || typeof AudioContext === 'undefined') {
        return fail('This browser cannot record audio on this page. Type your answer instead.')
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        })
      } catch (error) {
        if (!stopped) fail(microphoneProblem(error))
        return
      }
      context = new AudioContext()
      // Without a click on this page since it loaded, the browser keeps audio asleep
      await Promise.race([context.resume(), new Promise((done) => setTimeout(done, 500))])
      if (stopped) return release()
      if (context.state !== 'running') return fail('Press “Turn mic on” to start listening.')
      const analyser = context.createAnalyser()
      context.createMediaStreamSource(stream).connect(analyser)
      setMic({ stream, analyser, mimeType })
    }
    void open()
    return () => {
      stopped = true
      setMic(null)
      release()
    }
  }, [enabled, wanted])

  useEffect(() => {
    if (!mic || !listening) return
    const detector = createSpeechDetector()
    const samples = new Float32Array(mic.analyser.fftSize)
    let segment: Segment
    const begin = () => {
      segment = recordSegment(mic, (audio) => send(audio, turnId))
    }
    const cut = () => {
      segment.stop()
      begin()
    }
    begin()
    const timer = setInterval(() => {
      mic.analyser.getFloatTimeDomainData(samples)
      const event = detector.feed(loudness(samples))
      if (detector.speaking) segment.heard = true
      segment.age += TICK_MS
      if (event === 'started') setSpeaking(true)
      if (event === 'paused') {
        setSpeaking(false)
        cut()
      }
      if (event === 'done') latest.current.onDone()
      if (segment.age >= (segment.heard ? MAX_SEGMENT_MS : IDLE_SEGMENT_MS)) cut()
    }, TICK_MS)
    return () => {
      clearInterval(timer)
      setSpeaking(false)
      segment.stop()
    }
  }, [mic, listening, turnId, send])

  const toggle = useCallback(() => {
    setProblem(null)
    setHeardNothing(false)
    setWanted((value) => !value)
  }, [])

  const on = enabled && wanted
  const phase: MicPhase = !on ? 'off' : !mic ? 'starting' : speaking ? 'speaking' : 'listening'
  return {
    on,
    phase,
    busy: pending > 0,
    heardNothing,
    problem,
    toggle,
    retry: unsent && unsent.turnId === turnId ? () => send(unsent.audio, turnId) : null,
  }
}

export type HandsFree = ReturnType<typeof useHandsFree>

interface Segment {
  /** Speech was heard during it, so it is worth writing down. */
  heard: boolean
  age: number
  stop: () => void
}

function recordSegment(mic: Mic, onSpeech: (audio: Blob) => void): Segment {
  const recorder = new MediaRecorder(mic.stream, {
    mimeType: mic.mimeType,
    audioBitsPerSecond: BITS_PER_SECOND,
  })
  const chunks: Blob[] = []
  const segment: Segment = {
    heard: false,
    age: 0,
    stop: () => {
      if (recorder.state !== 'inactive') recorder.stop()
    },
  }
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data)
  }
  recorder.onstop = () => {
    const audio = new Blob(chunks, { type: mic.mimeType })
    if (segment.heard && audio.size > 0) onSpeech(audio)
  }
  recorder.start()
  return segment
}

function loudness(samples: Float32Array): number {
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.sqrt(sum / samples.length)
}

const mayPass = (error: unknown) =>
  error instanceof ApiError && (error.status === 0 || error.status === 429 || error.status >= 500)

function microphoneProblem(error: unknown): string {
  const name = error instanceof DOMException ? error.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Microphone access was refused. To speak, allow the microphone for this site in your browser’s settings. You can type your answer instead.'
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'No microphone was found. Type your answer instead.'
  }
  if (name === 'NotReadableError') {
    return 'The microphone is in use by another app, or could not be started. Type your answer instead.'
  }
  return 'The microphone could not be started. Type your answer instead.'
}

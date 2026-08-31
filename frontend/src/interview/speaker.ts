/** Says one thing after another in the interviewer's voice. */
import { synthesize } from './voiceApi'

export type VoicePhase =
  | 'silent'
  | 'loading'
  | 'speaking'
  /** The browser plays no sound until somebody has clicked on the page. */
  | 'blocked'

type Outcome = 'done' | 'blocked' | 'failed'

/** This many phrases stay ready to be said again. */
const KEPT = 16
/** And this many are fetched before it is their turn, so that there is no gap between them. */
const AHEAD = 3
/** Some browser voices never say that they have finished. */
const longestSpeechMs = (text: string) => 5000 + text.length * 120

interface Options {
  /** The server's voice can be used. The browser's own is the fallback. */
  server: () => boolean
  onPhase: (phase: VoicePhase) => void
  /** Whether the last phrase could not be said at all. */
  onFailed: (failed: boolean) => void
}

export class Speaker {
  private readonly options: Options
  /** One element for everything: Safari allows sound per element, once it was started by a click. */
  private readonly audio = new Audio()
  private readonly requests = new AbortController()
  private readonly clips = new Map<string, Promise<string>>()
  private queue: string[] = []
  private phase: VoicePhase = 'silent'
  /** Goes up whenever everything before it is to be forgotten. */
  private run = 0
  private silence: () => void = () => undefined

  constructor(options: Options) {
    this.options = options
    browserVoice() // the list is loaded on first use, and is empty until then
  }

  /** Adds to what is being said. */
  say(texts: string[]): void {
    this.queue.push(...texts.flatMap(inPhrases))
    this.fetchAhead()
    if (this.phase === 'silent') void this.next()
  }

  stop(): void {
    this.run += 1
    this.queue = []
    this.silence()
    this.enter('silent')
  }

  /** Carries on where the browser refused to play. Call it from a click. */
  resume(): void {
    if (this.phase === 'blocked') void this.next()
  }

  close(): void {
    this.stop()
    this.requests.abort()
    for (const clip of this.clips.values()) letGo(clip)
    this.clips.clear()
  }

  private async next(): Promise<void> {
    const text = this.queue[0]
    if (text === undefined) return this.enter('silent')
    const run = this.run
    this.enter('loading')
    this.fetchAhead()
    const url = this.options.server() ? await this.clip(text).catch(() => null) : null
    if (run !== this.run) return
    const outcome = await (url ? this.play(url) : this.readInBrowser(text))
    if (run !== this.run) return
    if (outcome === 'blocked') return this.enter('blocked')
    this.options.onFailed(outcome === 'failed')
    this.queue.shift()
    return this.next()
  }

  private fetchAhead(): void {
    if (!this.options.server()) return
    for (const text of this.queue.slice(0, AHEAD)) void this.clip(text).catch(() => undefined)
  }

  private clip(text: string): Promise<string> {
    const known = this.clips.get(text)
    if (known) return known
    const clip = synthesize(text, this.requests.signal).then((audio) => URL.createObjectURL(audio))
    this.clips.set(text, clip)
    // One that failed is asked for again the next time
    clip.catch(() => this.clips.delete(text))
    const [oldest] = this.clips.keys()
    if (this.clips.size > KEPT && oldest !== undefined) {
      letGo(this.clips.get(oldest))
      this.clips.delete(oldest)
    }
    return clip
  }

  private play(url: string): Promise<Outcome> {
    const { audio, run } = this
    return new Promise((resolve) => {
      this.silence = () => {
        audio.pause()
        resolve('done')
      }
      audio.onended = () => resolve('done')
      audio.onerror = () => resolve('failed')
      audio.src = url
      audio.play().then(
        () => run === this.run && this.enter('speaking'),
        (error: unknown) => {
          const refused = error instanceof DOMException && error.name === 'NotAllowedError'
          resolve(refused ? 'blocked' : 'failed')
        },
      )
    })
  }

  private readInBrowser(text: string): Promise<Outcome> {
    const voice = browserVoice()
    if (!voice) return Promise.resolve('failed')
    return new Promise((resolve) => {
      const words = new SpeechSynthesisUtterance(text)
      words.voice = voice
      words.lang = voice.lang
      const end = (outcome: Outcome) => {
        clearTimeout(timer)
        resolve(outcome)
      }
      const timer = setTimeout(() => end('done'), longestSpeechMs(text))
      this.silence = () => {
        speechSynthesis.cancel()
        end('done')
      }
      words.onend = () => end('done')
      words.onerror = ({ error }) => end(error === 'not-allowed' ? 'blocked' : 'failed')
      this.enter('speaking')
      speechSynthesis.speak(words)
    })
  }

  private enter(phase: VoicePhase): void {
    if (phase === this.phase) return
    this.phase = phase
    this.options.onPhase(phase)
  }
}

/** Longer texts are said sentence by sentence: the first is ready long before all of them are. */
const LONG = 100
const SHORT = 30

export function inPhrases(text: string): string[] {
  if (text.length <= LONG) return [text]
  const phrases: string[] = []
  for (const sentence of text.split(/(?<=[.!?]) +/)) {
    const last = phrases.at(-1)
    if (last !== undefined && last.length < SHORT) phrases[phrases.length - 1] = `${last} ${sentence}`
    else phrases.push(sentence)
  }
  return phrases
}

function letGo(clip: Promise<string> | undefined): void {
  void clip?.then(
    (url) => URL.revokeObjectURL(url),
    () => undefined,
  )
}

/** An English voice of this computer. Others would send the text to their maker. */
function browserVoice(): SpeechSynthesisVoice | undefined {
  if (!('speechSynthesis' in window)) return undefined
  return speechSynthesis
    .getVoices()
    .find(({ lang, localService }) => localService && lang.toLowerCase().startsWith('en'))
}

import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { MAX_ANSWER_LENGTH } from '../api/ws'
import { Button } from '../components/Button'
import type { SpokenAnswer } from './useInterview'
import { MicButton, MicStatus } from './MicControls'
import { useHandsFree } from './useHandsFree'

/** What any way of answering must support. Speaking only ever adds text to the box. */
export interface AnswerInputProps {
  onSubmit: (answer: SpokenAnswer) => void
  /** The text so far, owned by the page so that it survives a lost connection. */
  draft: string
  onDraftChange: (text: string) => void
  /** Adds to the end of the text as it is when called, which may be after more typing. */
  onDraftAppend: (text: string) => void
  /** Why an answer cannot be sent right now, or null if it can. */
  blocked: string | null
  /** The question being answered. A transcript counts as spoken for its own question only. */
  turnId: string | null
  /** Offer to speak the answer as well as type it. */
  voice?: boolean
  /** The question is being read out: the microphone must not take it for an answer. */
  muted?: boolean
}

/** How long a finished spoken answer waits to be sent, so that it can still be stopped. */
export const AUTO_SEND_S = 5

/** The answer in the box came from speech, and how sure the speech service was of the words. */
interface Spoken {
  turnId: string | null
  confidence: number | null
}

export function AnswerInput({
  onSubmit,
  draft,
  onDraftChange,
  onDraftAppend,
  blocked,
  turnId,
  voice = false,
  muted = false,
}: AnswerInputProps) {
  const id = useId()
  const box = useRef<HTMLTextAreaElement>(null)
  const [spoken, setSpoken] = useState<Spoken | null>(null)
  const spokenNow = spoken !== null && spoken.turnId === turnId ? spoken : null
  // The question whose answer sounded finished
  const [doneFor, setDoneFor] = useState<string | null>(null)
  const mic = useHandsFree({
    enabled: voice,
    turnId,
    listening: blocked === null && !muted,
    onHeard: (heard, confidence) => {
      onDraftAppend(heard)
      setSpoken((previous) => ({
        turnId,
        confidence:
          previous?.turnId === turnId ? lowest(previous.confidence, confidence) : confidence,
      }))
    },
    onDone: () => setDoneFor(turnId),
  })
  const text = draft.trim()
  const remaining = MAX_ANSWER_LENGTH - draft.length
  const busy = mic.busy || mic.phase === 'speaking'
  const canSend = text !== '' && blocked === null && !busy && remaining >= 0
  const finishing = turnId !== null && doneFor === turnId && spokenNow !== null && canSend

  // The Begin button, which had the focus, is gone by now
  useEffect(() => box.current?.focus(), [])

  // Speaking again means the answer was not finished after all
  if (mic.phase === 'speaking' && doneFor !== null) setDoneFor(null)

  const send = () => {
    if (!canSend) return
    onSubmit({
      text,
      spoken: spokenNow !== null,
      stt_confidence: spokenNow?.confidence ?? null,
    })
    setSpoken(null)
    setDoneFor(null)
  }
  const sendingIn = useCountdown(finishing ? AUTO_SEND_S : null, send)
  const onFormSubmit = (event: FormEvent) => {
    event.preventDefault()
    send()
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      send()
    }
  }

  return (
    <form onSubmit={onFormSubmit}>
      <label htmlFor={id} className="px-1 font-[600]">
        Your answer
      </label>
      <textarea
        ref={box}
        id={id}
        rows={7}
        maxLength={MAX_ANSWER_LENGTH}
        value={draft}
        aria-describedby={`${id}-hint`}
        onChange={(event) => {
          onDraftChange(event.target.value)
          // Whoever is typing is not finished
          setDoneFor(null)
          // An emptied box holds nothing that was spoken
          if (!event.target.value.trim()) setSpoken(null)
        }}
        onKeyDown={onKeyDown}
        className="mt-2 block field-sizing-content max-h-[60vh] min-h-40 w-full resize-y rounded-control border border-edge bg-field px-4 py-3 text-lg leading-relaxed text-field-ink"
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" busy={!canSend}>
          Send answer
        </Button>
        {voice && <MicButton mic={mic} />}
        <p id={`${id}-hint`} className="px-2 text-sm text-muted">
          {blocked ??
            (busy ? 'You can send once your words are in the box.' : 'Ctrl or ⌘ + Enter also sends.')}
          {remaining < 0
            ? ` ${-remaining} characters over the limit. Shorten it to send.`
            : remaining <= 500 && ` ${remaining} characters left.`}
        </p>
      </div>
      {voice && (
        <MicStatus
          mic={mic}
          spoken={spokenNow !== null}
          sendingIn={sendingIn}
          onKeepEditing={() => setDoneFor(null)}
        />
      )}
    </form>
  )
}

/** Counts down from `seconds` while it is not null, then calls `onZero` once. */
function useCountdown(seconds: number | null, onZero: () => void): number | null {
  const [left, setLeft] = useState<number | null>(null)
  const zero = useRef(onZero)
  useEffect(() => {
    zero.current = onZero
  })
  if (seconds === null && left !== null) setLeft(null)
  if (seconds !== null && left === null) setLeft(seconds)
  useEffect(() => {
    if (left === null) return
    const timer = setTimeout(() => {
      if (left > 1) setLeft(left - 1)
      else zero.current()
    }, 1000)
    return () => clearTimeout(timer)
  }, [left])
  return seconds === null ? null : left
}

/** The lower of two confidences, where null means the service did not say. */
function lowest(a: number | null, b: number | null): number | null {
  if (a === null) return b
  if (b === null) return a
  return Math.min(a, b)
}

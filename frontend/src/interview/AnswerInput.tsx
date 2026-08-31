import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { MAX_ANSWER_LENGTH } from '../api/ws'
import { Button } from '../components/Button'
import { ConfirmAction } from '../components/ConfirmAction'
import { MicStatus } from './MicControls'
import { EXPLAIN, SKIP } from './quickAnswers'
import type { Submission } from './useInterview'
import { useHandsFree } from './useHandsFree'

/** What any way of answering must support. Speaking only ever adds text to the box. */
export interface AnswerInputProps {
  onSubmit: (answer: Submission) => void
  /** The text so far, owned by the page so that it survives a lost connection. */
  draft: string
  onDraftChange: (text: string) => void
  /** Adds to the end of the text as it is when called, which may be after more typing. */
  onDraftAppend: (text: string) => void
  /** Why an answer cannot be sent right now, or null if it can. */
  blocked: string | null
  /** The question being answered, if there is one. */
  turnId: string | null
  /** Offer to speak the answer as well as type it. */
  voice?: boolean
  /** The question is being read out: the microphone must not take it for an answer. */
  muted?: boolean
  /** Shown in the corner of this panel. */
  camera?: ReactNode
}

/** How long a finished spoken answer waits to be sent, so that it can still be stopped. */
const AUTO_SEND_S = 8
/** Anything shorter is more likely a remark, such as "yes, I can answer that", than an answer. */
const MIN_AUTO_SEND_WORDS = 8

export function AnswerInput({
  onSubmit,
  draft,
  onDraftChange,
  onDraftAppend,
  blocked,
  turnId,
  voice = false,
  muted = false,
  camera,
}: AnswerInputProps) {
  const id = useId()
  const box = useRef<HTMLTextAreaElement>(null)
  // There are spoken words in the box, and how sure the speech service was of them
  const [spoken, setSpoken] = useState<{ confidence: number | null } | null>(null)
  // The question whose answer sounded finished
  const [doneFor, setDoneFor] = useState<string | null>(null)
  const mic = useHandsFree({
    enabled: voice,
    turnId,
    listening: blocked === null && !muted,
    onHeard: (heard, confidence) => {
      onDraftAppend(heard)
      setSpoken((previous) => ({
        confidence: previous ? lowest(previous.confidence, confidence) : confidence,
      }))
    },
    onDone: () => setDoneFor(turnId),
  })
  const text = draft.trim()
  const remaining = MAX_ANSWER_LENGTH - draft.length
  const busy = mic.busy || mic.phase === 'speaking'
  const canSend = text !== '' && blocked === null && !busy && remaining >= 0
  const finished = turnId !== null && doneFor === turnId && spoken !== null && canSend
  const longEnough = text.split(/\s+/).length >= MIN_AUTO_SEND_WORDS

  // The Begin button, which had the focus, is gone by now
  useEffect(() => box.current?.focus(), [])

  // Speaking again means the answer was not finished after all
  if (mic.phase === 'speaking' && doneFor !== null) setDoneFor(null)

  const send = () => {
    if (!canSend) return
    onSubmit({ text, spoken: spoken !== null, stt_confidence: spoken?.confidence ?? null })
    setSpoken(null)
    setDoneFor(null)
  }
  const sendingIn = useCountdown(finished && longEnough ? AUTO_SEND_S : null, send)
  const explain = () => {
    onSubmit({ text: EXPLAIN, spoken: false, stt_confidence: null, keepDraft: true })
    setDoneFor(null)
  }
  const skip = () => {
    onSubmit({ text: SKIP, spoken: false, stt_confidence: null })
    setSpoken(null)
    setDoneFor(null)
    box.current?.focus()
  }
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
    <form onSubmit={onFormSubmit} className="flex flex-1 flex-col">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <label htmlFor={id} className="mb-3 block text-[1.0625rem] font-[620]">
            Your answer
          </label>
          {voice && (
            <MicStatus
              mic={mic}
              spoken={spoken !== null}
              reading={muted}
              waiting={blocked === null}
            />
          )}
        </div>
        {camera}
      </div>
      <textarea
        ref={box}
        id={id}
        rows={6}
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
        className="mt-4 block min-h-40 w-full flex-1 resize-y rounded-control border border-edge bg-field px-4 py-3 text-base leading-relaxed text-field-ink lg:max-h-96 lg:resize-none"
      />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" busy={!canSend}>
          Send answer
        </Button>
        <Button busy={blocked !== null || busy} onClick={explain}>
          Explain the question
        </Button>
        {blocked === null && (text || busy) ? (
          <ConfirmAction
            trigger="Skip question"
            question="Skip this question?"
            detail="What you have written or said for it is deleted."
            confirm="Skip it"
            cancel="Keep answering"
            onOpen={() => setDoneFor(null)}
            onConfirm={() => {
              skip()
              return Promise.resolve()
            }}
          />
        ) : (
          <Button busy={blocked !== null} onClick={skip}>
            Skip question
          </Button>
        )}
      </div>
      {/* Under the buttons, so that they stay where they are when this changes */}
      <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 ${finished ? 'mt-3' : ''}`}>
        {/* Always mounted, so that each change inside it is announced */}
        <p role="status" className="font-[600]">
          {finished &&
            (longEnough ? 'Sounds like you have finished.' : 'Press Send when you are done.')}
        </p>
        {sendingIn !== null && (
          <>
            {/* Shown, not read out every second */}
            <p className="text-muted tabular-nums">Sending in {sendingIn} s. Speak to add more.</p>
            <Button size="sm" onClick={() => setDoneFor(null)}>
              Keep editing
            </Button>
          </>
        )}
      </div>
      <p id={`${id}-hint`} className="mt-3 text-sm text-muted">
        {blocked ??
          (busy ? 'You can send once your words are in the box.' : 'Ctrl or ⌘ + Enter also sends.')}
        {remaining < 0
          ? ` ${-remaining} characters over the limit. Shorten it to send.`
          : remaining <= 500 && ` ${remaining} characters left.`}
      </p>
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

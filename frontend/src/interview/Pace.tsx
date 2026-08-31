import { useEffect, useRef, useState } from 'react'
import { Button } from '../components/Button'
import { Notice } from '../components/Feedback'

/** This long without a word or a key, and the interviewer offers help. */
const QUIET_S = 40
/** After the time for the question is over, this much is left to finish a thought. */
const GRACE_S = 30
const MORE_S = 120
/** Whoever typed this recently is still busy. */
const TYPING_S = 3

export const ENCOURAGEMENT =
  'Take your time. If something about the question is unclear, just ask me.'
export const TIME_WARNING =
  'We should move on soon. Please finish your thought, or ask for more time.'

/**
 * Watches the time for one question, as an interviewer would: offers help in a long silence, says
 * when it is time to move on, and then does. Give it a key per question.
 */
export function Pace({
  seconds,
  paused,
  speaking,
  empty,
  activity,
  say,
  onOver,
}: {
  /** Meant for this question. */
  seconds: number
  /** The clock stands still while the interviewer talks or words are being written down. */
  paused: boolean
  speaking: boolean
  /** Nothing has been said or typed yet. */
  empty: boolean
  /** Changes whenever the candidate does something. */
  activity: string
  say: (text: string) => void
  onOver: () => void
}) {
  const [time, setTime] = useState({ used: 0, quiet: 0 })
  const [limit, setLimit] = useState(seconds)
  const [seen, setSeen] = useState(activity)
  const latest = useRef({ say, onOver })
  useEffect(() => {
    latest.current = { say, onOver }
  })

  if (seen !== activity) {
    setSeen(activity)
    setTime({ ...time, quiet: 0 })
  }
  useEffect(() => {
    if (paused) return
    const timer = setInterval(
      () => setTime(({ used, quiet }) => ({ used: used + 1, quiet: speaking ? 0 : quiet + 1 })),
      1000,
    )
    return () => clearInterval(timer)
  }, [paused, speaking])

  const warned = time.used >= limit
  const left = Math.max(0, limit + GRACE_S - time.used)
  const busy = speaking || time.quiet < TYPING_S
  const over = left === 0 && !busy && !paused
  const stuck = empty && !warned && time.quiet >= QUIET_S

  const encouraged = useRef(false)
  useEffect(() => {
    if (!stuck || encouraged.current) return
    encouraged.current = true
    latest.current.say(ENCOURAGEMENT)
  }, [stuck])
  useEffect(() => {
    if (warned) latest.current.say(TIME_WARNING)
  }, [warned])
  useEffect(() => {
    if (over) latest.current.onOver()
  }, [over])

  return (
    <>
      {/* Always mounted, so that each change inside it is announced */}
      <p role="status" className={stuck ? 'mt-3 text-sm text-muted' : 'sr-only'}>
        {warned ? 'It is time to move on soon.' : stuck && ENCOURAGEMENT}
      </p>
      {warned && (
        <Notice tone="caution" className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p>
            {left > 0 ? (
              <>
                Next question in <span className="font-[620] tabular-nums">{left} s</span>.{' '}
              </>
            ) : (
              'Next question as soon as you pause. '
            )}
            {empty ? 'You can still answer.' : 'What you have so far will be sent.'}
          </p>
          <Button size="sm" onClick={() => setLimit(time.used + MORE_S)}>
            More time
          </Button>
        </Notice>
      )}
    </>
  )
}

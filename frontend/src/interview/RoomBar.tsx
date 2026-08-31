import { Maximize } from 'lucide-react'
import { Link } from 'react-router'
import type { InterviewDetail } from '../api/types'
import { Button, buttonClass } from '../components/Button'
import { ConfirmAction } from '../components/ConfirmAction'
import { MODE_LABELS } from '../lib/format'
import { Countdown } from './Countdown'
import { useFullscreen } from './fullscreen'
import type { InterviewState } from './state'

/** Always in sight: what this is about, how far along it is, the time left, and the way out. */
export function RoomBar({
  interview,
  over,
  questionNumber,
  topics,
  secondsLeft,
  onEnd,
}: {
  interview: InterviewDetail
  /** There is nothing left to answer. */
  over: boolean
  questionNumber: number | undefined
  topics: InterviewState['topics']
  secondsLeft: number | null
  onEnd: () => Promise<void>
}) {
  const names = interview.project_names.join(', ')
  return (
    <header className="room-bar sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-rule bg-sheet px-4 py-2 sm:px-8 lg:h-14 lg:flex-nowrap lg:gap-x-6 lg:py-0">
      <h1 className="min-w-0 flex-1 truncate text-base" title={names}>
        {names}
        <span className="ml-2 text-sm font-normal text-muted">{MODE_LABELS[interview.mode]}</span>
      </h1>
      {over ? (
        <Link to="/interviews" className={buttonClass('secondary', 'sm')}>
          Back to interviews
        </Link>
      ) : (
        <>
          <div className="order-last flex w-full items-center gap-4 lg:order-none lg:w-auto lg:gap-6">
            <Progress questionNumber={questionNumber} topics={topics} />
            {secondsLeft !== null && <Countdown seconds={secondsLeft} />}
          </div>
          <FullscreenButton />
          {/* The question it asks opens under the bar, so that the bar keeps its height */}
          <div className="*:[[role=alertdialog]]:absolute *:[[role=alertdialog]]:top-full *:[[role=alertdialog]]:right-4 sm:*:[[role=alertdialog]]:right-8 *:[[role=alertdialog]]:mt-2 *:[[role=alertdialog]]:w-[min(26rem,calc(100vw-2rem))]">
            <ConfirmAction
              trigger="End interview"
              question="End the interview now?"
              detail="It is scored on the answers you have sent. What you did not get to is reported as not assessed, and text you have not sent is lost."
              confirm="End and score it"
              cancel="Keep going"
              onConfirm={onEnd}
            />
          </div>
        </>
      )}
    </header>
  )
}

function Progress({
  questionNumber,
  topics,
}: {
  questionNumber: number | undefined
  topics: InterviewState['topics']
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-x-3 text-sm text-muted">
      {questionNumber !== undefined && (
        <p className="font-[600] whitespace-nowrap text-ink">Question {questionNumber}</p>
      )}
      {topics && topics.total > 0 && (
        <>
          <p className="whitespace-nowrap">
            {topics.covered} of {topics.total} topics covered
          </p>
          <span
            aria-hidden="true"
            className="h-1.5 min-w-8 flex-1 overflow-hidden rounded-full bg-raised lg:w-24 lg:flex-none"
          >
            <span
              className="block h-full rounded-full bg-ink transition-[width] duration-300"
              style={{ width: `${(topics.covered / topics.total) * 100}%` }}
            />
          </span>
        </>
      )}
    </div>
  )
}

function FullscreenButton() {
  const { supported, full, enter } = useFullscreen()
  if (!supported || full) return null
  return (
    <Button onClick={enter} aria-label="Go full screen">
      <Maximize aria-hidden="true" className="size-4" />
      <span className="hidden xl:inline">Full screen</span>
    </Button>
  )
}

import { useQuery } from '@tanstack/react-query'
import { Fragment, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { configQuery, interviewQuery, isOver, projectsQuery } from '../api/queries'
import type { InterviewDetail } from '../api/types'
import { Button, buttonClass } from '../components/Button'
import { CodeRefList } from '../components/CodeRef'
import { ConfirmAction } from '../components/ConfirmAction'
import { ErrorText, Notice, Working } from '../components/Feedback'
import { Steps } from '../components/Steps'
import { MODE_LABELS } from '../lib/format'
import { AnswerInput } from './AnswerInput'
import { CameraPanel } from './camera/CameraPanel'
import { Countdown, useSecondsLeft } from './Countdown'
import { leaveFullscreen, useFullscreen } from './fullscreen'
import { ReadAloud } from './ReadAloud'
import { RetryScoring } from './RetryScoring'
import type { Exchange, InterviewState } from './state'
import { Feedback, Transcript } from './Transcript'
import { useInterview } from './useInterview'

const POLL_MS = 2000
const SLOW_REPLY_MS = 30_000

export function InterviewRoom({ interview: initial }: { interview: InterviewDetail }) {
  const { state, current, submit, resendLast, end, setDraft, appendToDraft, retryNow } =
    useInterview(initial.id)
  const voice = useQuery(configQuery).data?.voice_enabled ?? false
  const secondsLeft = useSecondsLeft(state.ended ? null : state.clock)
  const timeUp = secondsLeft === 0
  const interview = useInterviewUntilDone(initial, state.ended || timeUp)
  const repo = useOnlyRepo(interview)

  const ended = state.ended || isOver(interview.status)
  const answered = state.exchanges.filter(({ answer }) => answer !== null)
  const lastAnswered = answered.at(-1)

  const blocked = whyBlocked(state, current)
  const [reading, setReading] = useState(false)
  const screen = useFullscreen()
  const over = ended || state.connection === 'refused'
  // The interview is over, or left: give the screen back
  useEffect(() => {
    if (over) leaveFullscreen()
  }, [over])
  useEffect(() => leaveFullscreen, [])
  return (
    <div className="mx-auto max-w-4xl">
      <title>{`${MODE_LABELS[interview.mode]} · AI Interviewer`}</title>
      <div className="room-bar sticky top-0 z-10 flex flex-wrap items-center gap-x-6 gap-y-2 bg-ground px-1 pt-5 pb-4 sm:px-2">
        <h1 className="mr-auto min-w-0 text-xl leading-tight">
          {MODE_LABELS[interview.mode]}: {interview.project_names.join(', ')}
        </h1>
        {!ended && state.topics && state.topics.total > 0 && (
          <div className="order-last w-full text-sm text-muted sm:order-none sm:w-44">
            <p>
              {state.topics.covered} of {state.topics.total} topics covered
            </p>
            <Steps
              value={state.topics.covered}
              max={state.topics.total}
              className="mt-1 text-ink"
            />
          </div>
        )}
        {!ended && secondsLeft !== null && <Countdown seconds={secondsLeft} />}
      </div>

      {ended ? (
        <Outcome interview={interview} />
      ) : state.connection === 'refused' ? (
        <div className="sheet p-(--pad)">
          <ErrorText error={state.error} />
          <Link to="/projects" className={`mt-6 ${buttonClass()}`}>
            Back to my projects
          </Link>
        </div>
      ) : (
        <div className="space-y-4">
          <ConnectionNotice state={state} onRetry={retryNow} />
          <ErrorText error={state.error} />
          {screen.supported && !screen.full && (
            <Notice tone="caution" className="flex flex-wrap items-center justify-between gap-3">
              <p>The interview is meant to fill your screen.</p>
              <Button onClick={screen.enter}>Go full screen</Button>
            </Notice>
          )}
          {timeUp && (
            <Notice tone="caution">
              Time is up. Send what you have, or end the interview below.
            </Notice>
          )}

          <section aria-label="Current question" className="sheet arrives p-(--pad)">
            {current && (
              <div className="mb-3 flex flex-wrap items-baseline gap-x-5 gap-y-1 text-sm text-muted">
                <p>Question {state.exchanges.length}</p>
                {current.topic && (
                  <p className="font-[550] text-ink">
                    <BreakAfterSlashes text={current.topic} />
                  </p>
                )}
                {current.difficulty && <p>Difficulty {current.difficulty.slice(1)} of 4</p>}
              </div>
            )}
            {/* Always mounted, so that each change inside it is announced */}
            <div role="status">
              {current ? (
                <p className="max-w-[34em] text-2xl leading-snug font-[550] sm:text-[1.75rem]">
                  {current.question}
                </p>
              ) : (
                <Working className="text-xl">
                  {answered.length > 0 ? 'Reading your answer' : 'Preparing the first question'}
                </Working>
              )}
            </div>
            {current ? (
              <div className="mt-6 space-y-4" key={current.turnId}>
                <CodeRefList
                  label="Code this question is about"
                  values={current.citations}
                  repo={repo}
                />
                {voice && <ReadAloud text={current.question} onPlayingChange={setReading} />}
              </div>
            ) : (
              <SlowReply
                key={answered.length}
                onResend={
                  answered.length > 0 && state.connection === 'open' ? resendLast : undefined
                }
              />
            )}
          </section>

          {/* Blue while it is the candidate's turn */}
          <div className={`p-3 transition-colors duration-300 sm:p-4 ${blocked ? 'sheet' : 'act'}`}>
            <AnswerInput
              onSubmit={submit}
              draft={state.draft}
              onDraftChange={setDraft}
              onDraftAppend={appendToDraft}
              blocked={blocked}
              turnId={current?.turnId ?? null}
              voice={voice}
              muted={reading}
            />
          </div>

          {lastAnswered?.feedback && (
            <section aria-labelledby="feedback" className="sheet p-(--pad)">
              <h2 id="feedback" className="mb-4 text-xl">
                Feedback on your last answer
              </h2>
              <Feedback feedback={lastAnswered.feedback} />
            </section>
          )}

          <ConfirmAction
            trigger="End interview"
            question="End the interview now?"
            detail="It is scored on the answers you have sent. Anything you did not get to is reported as not assessed. Text you have not sent is lost."
            confirm="End and score it"
            cancel="Keep going"
            onConfirm={end}
          />
        </div>
      )}

      {!over && (
        <>
          {/* Room to scroll the last controls clear of the camera */}
          <div aria-hidden="true" className="h-48" />
          <CameraPanel />
        </>
      )}

      {answered.length > 0 && (
        <section aria-labelledby="transcript" className="sheet mt-10 p-(--pad)">
          <h2 id="transcript" className="mb-6 text-2xl">
            {ended ? 'Transcript' : 'Earlier questions'}
          </h2>
          <Transcript
            repo={repo}
            exchanges={
              ended
                ? answered
                : // Newest first; the latest feedback is already shown above
                  answered
                    .map((item) => (item === lastAnswered ? { ...item, feedback: null } : item))
                    .reverse()
            }
          />
        </section>
      )}
    </div>
  )
}

/** A topic may hold a file path: let it break after a slash, not inside a name. */
function BreakAfterSlashes({ text }: { text: string }) {
  return text.split('/').map((part, index) => (
    <Fragment key={index}>
      {index > 0 && (
        <>
          /<wbr />
        </>
      )}
      {part}
    </Fragment>
  ))
}

function whyBlocked(state: InterviewState, current: Exchange | null): string | null {
  if (state.connection !== 'open') return 'You can send this once the connection is back.'
  if (!current) return 'You can send an answer when the next question is here.'
  return null
}

/** The stored interview, checked again and again once it may have ended, until it is final. */
function useInterviewUntilDone(initial: InterviewDetail, watching: boolean): InterviewDetail {
  const { data } = useQuery({
    ...interviewQuery(initial.id),
    refetchInterval: ({ state }) => {
      const status = state.data?.status
      const final = status === 'done' || status === 'failed'
      return (watching || status === 'scoring') && !final ? POLL_MS : false
    },
  })
  return data ?? initial
}

/**
 * Citations do not say which repository they are in. With one project there is only one
 * possibility, so they can link to GitHub; otherwise they stay plain text.
 */
function useOnlyRepo(interview: InterviewDetail) {
  const { data } = useQuery({ ...projectsQuery, refetchInterval: false })
  const [name, ...others] = interview.project_names
  if (!data || name === undefined || others.length > 0) return null
  const matches = data.filter((project) => project.name === name)
  return matches.length === 1 ? (matches[0]?.repo ?? null) : null
}

function ConnectionNotice({ state, onRetry }: { state: InterviewState; onRetry: () => void }) {
  const waiting = state.connection === 'waiting-to-retry'
  if (!waiting && (state.connection === 'open' || !state.joined)) return null
  return (
    <Notice tone="caution" className="flex flex-wrap items-center justify-between gap-3">
      <p role="alert">
        {state.joined
          ? 'Connection lost. Reconnecting; what you typed is kept.'
          : 'The interview is not answering. Trying again.'}
      </p>
      {waiting && <Button onClick={onRetry}>Try now</Button>}
    </Notice>
  )
}

/** Appears only when a reply takes unusually long, with a way out if it got lost. */
function SlowReply({ onResend }: { onResend?: () => void }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (slow) return
    const timer = setTimeout(() => setSlow(true), SLOW_REPLY_MS)
    return () => clearTimeout(timer)
  }, [slow])
  if (!slow) return null
  return (
    <div className="mt-4 flex flex-wrap items-center gap-3 text-muted">
      <p>This is taking longer than usual.</p>
      {onResend && (
        <Button
          onClick={() => {
            onResend()
            setSlow(false)
          }}
        >
          Send my answer again
        </Button>
      )}
    </div>
  )
}

function Outcome({ interview }: { interview: InterviewDetail }) {
  const { status } = interview
  return (
    <section
      aria-label="Result"
      className={`p-(--pad) ${status === 'done' ? 'act' : 'sheet'}`}
    >
      <div role="status">
        {status === 'done' ? (
          <p className={OUTCOME_TITLE}>Your report is ready.</p>
        ) : status === 'failed' ? (
          <p className={OUTCOME_TITLE}>This interview could not be scored.</p>
        ) : (
          <>
            <Working className={`${OUTCOME_TITLE} text-ink`}>Scoring your answers</Working>
            <p className="mt-3 max-w-prose text-muted">
              Every score needs a quote from you and a place in your code, so this can take a minute
              or two. You can leave this page; the report will be in your list of interviews.
            </p>
          </>
        )}
      </div>
      {status === 'failed' && (
        <ErrorText error={interview.error ?? 'No reason was given. Your answers are kept.'} />
      )}
      <div className="mt-6 flex flex-wrap items-start gap-2">
        {status === 'failed' && <RetryScoring interviewId={interview.id} variant="primary" />}
        {status === 'done' ? (
          <Link to={`/interviews/${interview.id}/report`} className={buttonClass('primary')}>
            Read the report
          </Link>
        ) : (
          <Link to="/projects" className={buttonClass()}>
            Back to my projects
          </Link>
        )}
      </div>
    </section>
  )
}

const OUTCOME_TITLE = 'text-2xl leading-tight font-[600] [font-stretch:112%]'

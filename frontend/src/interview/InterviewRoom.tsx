import { useQuery } from '@tanstack/react-query'
import { ChevronDown } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { configQuery, interviewQuery, isOver, projectsQuery } from '../api/queries'
import type { InterviewDetail } from '../api/types'
import { Button } from '../components/Button'
import { ErrorText, Notice } from '../components/Feedback'
import { Section } from '../components/Section'
import { MODE_LABELS } from '../lib/format'
import { AnswerInput } from './AnswerInput'
import { CameraPanel } from './camera/CameraPanel'
import { useSecondsLeft } from './Countdown'
import { leaveFullscreen } from './fullscreen'
import { Outcome } from './Outcome'
import { QuestionPanel } from './QuestionPanel'
import { RoomBar } from './RoomBar'
import { withNumbers, type Exchange, type InterviewState } from './state'
import { Feedback, Transcript } from './Transcript'
import { isAboutRepeating } from './requests'
import { useInterview, type Submission } from './useInterview'
import { useVoice, type Voice } from './useVoice'

const POLL_MS = 2000

export function InterviewRoom({ interview: initial }: { interview: InterviewDetail }) {
  const { state, current, submit, resendLast, end, setDraft, appendToDraft, retryNow } =
    useInterview(initial.id)
  const config = useQuery(configQuery).data
  // Until it is known, the server is asked: it says no if there is no voice
  const voice = useVoice(config?.voice_enabled ?? true)
  const secondsLeft = useSecondsLeft(state.ended ? null : state.clock)
  const timeUp = secondsLeft === 0
  const interview = useInterviewUntilDone(initial, state.ended || timeUp)
  const repo = useOnlyRepo(interview)

  const ended = state.ended || isOver(interview.status)
  const over = ended || state.connection === 'refused'
  const exchanges = withNumbers(state.exchanges)
  const answered = exchanges.filter(({ answer }) => answer !== null)
  const lastAnswered = answered.at(-1)

  useSpokenWords(state, current, voice)
  const answer = (submission: Submission) => {
    voice.stop() // they have heard enough
    submit(submission)
  }

  // The interview is over, or left: give the screen back
  useEffect(() => {
    if (over) leaveFullscreen()
  }, [over])
  useEffect(() => leaveFullscreen, [])

  return (
    <>
      <title>{`${MODE_LABELS[interview.mode]} · AI Interviewer`}</title>
      <RoomBar
        interview={interview}
        over={over}
        questionNumber={exchanges.at(-1)?.number}
        topics={state.topics}
        secondsLeft={secondsLeft}
        onEnd={() => {
          voice.stop()
          return end()
        }}
      />
      {over ? (
        <div className="mx-auto max-w-[56rem] space-y-5 px-4 py-6 sm:px-8 lg:py-8">
          {ended ? (
            <Outcome interview={interview} closing={state.remark} />
          ) : (
            <ErrorText error={state.error} />
          )}
          {answered.length > 0 && (
            <Section title="Transcript">
              <Transcript repo={repo} exchanges={answered} />
            </Section>
          )}
        </div>
      ) : (
        <div className="lg:grid lg:grid-cols-2 lg:grid-rows-[auto_1fr]">
          <div className="space-y-4 px-4 pt-4 pb-4 sm:px-8 lg:pt-8">
            <ConnectionNotice state={state} onRetry={retryNow} />
            {timeUp && (
              <Notice tone="caution">Time is up. Send what you have, or end the interview.</Notice>
            )}
            <QuestionPanel
              current={current}
              lastAnswer={lastAnswered?.answer ?? null}
              answeredCount={answered.length}
              repo={repo}
              remark={state.remark}
              voice={voice}
              onResend={lastAnswered && state.connection === 'open' ? resendLast : undefined}
            />
          </div>

          {/* Beside the question and always in full view; under it where the screen is narrow */}
          <div className="flex flex-col border-y border-rule bg-sheet px-4 py-5 sm:px-8 lg:sticky lg:top-14 lg:row-span-2 lg:h-[calc(100dvh-3.5rem)] lg:overflow-y-auto lg:border-y-0 lg:border-l lg:py-8">
            {state.error && (
              <div className="mb-4">
                <ErrorText error={state.error} />
              </div>
            )}
            <AnswerInput
              onSubmit={answer}
              draft={state.draft}
              onDraftChange={setDraft}
              onDraftAppend={appendToDraft}
              blocked={whyBlocked(state, current)}
              turnId={current?.turnId ?? null}
              voice={config?.voice_enabled ?? false}
              muted={voice.busy}
              timeS={timeUp ? null : (current?.timeS ?? null)}
              say={voice.say}
              onRepeat={() => {
                if (current) voice.read(current.question)
              }}
              camera={<CameraPanel />}
            />
          </div>

          <div className="space-y-4 px-4 pt-4 pb-10 sm:px-8 lg:pt-0">
            {lastAnswered?.feedback && (
              <Section title="Feedback on your last answer">
                <Feedback feedback={lastAnswered.feedback} />
              </Section>
            )}
            {answered.length > 0 && (
              <section aria-label="Earlier questions" className="sheet">
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-sheet px-(--pad) py-3.5 font-[600]">
                    Earlier questions ({answered.length})
                    <ChevronDown
                      aria-hidden="true"
                      className="size-4 text-muted transition-transform group-open:rotate-180"
                    />
                  </summary>
                  <div className="border-t border-rule p-(--pad)">
                    <Transcript
                      repo={repo}
                      // Newest first; the latest feedback is already shown above
                      exchanges={answered
                        .map((item) => (item === lastAnswered ? { ...item, feedback: null } : item))
                        .reverse()}
                    />
                  </div>
                </details>
              </section>
            )}
          </div>
        </div>
      )}
    </>
  )
}

/** Says aloud whatever the interviewer has to say, once. */
function useSpokenWords(
  { remark, exchanges }: InterviewState,
  current: Exchange | null,
  { say }: Voice,
) {
  const before = exchanges.at(-2)?.answer ?? ''
  const saidAhead = useRef<string | null>(null)
  const saidTurns = useRef(new Set<string>())
  useEffect(() => {
    if (!remark) return
    saidAhead.current = remark
    say(remark)
  }, [remark, say])
  useEffect(() => {
    // A question can come back, for example when an answer could not be sent
    if (!current || saidTurns.current.has(current.turnId)) return
    saidTurns.current.add(current.turnId)
    const words: string[] = []
    if (current.live && current.remark && current.remark !== saidAhead.current) {
      words.push(current.remark)
    }
    // After a doubt about it, nobody wants to hear the same question again, unless they said so
    const again = isAboutRepeating(before) || isAboutRepeating(current.remark ?? '')
    const heard = current.live && current.repeated && !again
    if (!heard || words.length === 0) words.push(current.question)
    saidAhead.current = null
    say(...words)
  }, [current, before, say])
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

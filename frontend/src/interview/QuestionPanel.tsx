import { Fragment, useEffect, useState } from 'react'
import type { Repo } from '../api/types'
import { Button } from '../components/Button'
import { Chip } from '../components/Chip'
import { CodeRefList } from '../components/CodeRef'
import { Working } from '../components/Feedback'
import { EXPLAIN, SKIP } from './quickAnswers'
import { Interviewer } from './Interviewer'
import type { Exchange } from './state'
import type { Voice } from './useVoice'

/** After this many seconds the wait is counted, so that it does not look stuck. */
const COUNT_FROM_S = 5
const SLOW_REPLY_S = 30

/** What the interviewer says: the question to answer, or what is happening until it is here. */
export function QuestionPanel({
  current,
  remark,
  lastAnswer,
  answeredCount,
  repo,
  voice,
  onResend,
}: {
  current: Exchange | null
  /** What the interviewer is saying while the next question is on its way. */
  remark: string | null
  /** What was sent last, to say what is being waited for. */
  lastAnswer: string | null
  answeredCount: number
  repo: Pick<Repo, 'url' | 'commit_sha'> | null
  voice: Voice
  /** Missing while there is nothing that could be sent again. */
  onResend?: () => void
}) {
  return (
    <section aria-label="Current question" className="sheet arrives p-(--pad)">
      <Interviewer
        voice={voice}
        waiting={current !== null}
        onReadAgain={() => {
          if (current) voice.read(current.question)
        }}
      />
      {current && (
        <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted">
          {current.followup && !current.repeated && <Chip>Follow-up</Chip>}
          {current.topic && (
            <p className="min-w-0 font-[550] text-ink">
              <BreakAfterSlashes text={current.topic} />
            </p>
          )}
          {current.difficulty && <p>Difficulty {current.difficulty.slice(1)} of 4</p>}
        </div>
      )}
      {/* Always mounted, so that each change inside it is announced */}
      <div role="status">
        {(current?.remark ?? remark) && (
          <p className="mb-3 max-w-[42em] text-[1.0625rem] leading-relaxed">
            {current?.remark ?? remark}
          </p>
        )}
        {current ? (
          <p className="max-w-[38em] text-xl leading-snug font-[600] sm:text-[1.375rem]">
            {current.question}
          </p>
        ) : (
          <Waiting key={answeredCount} lastAnswer={lastAnswer} movingOn={remark !== null} />
        )}
      </div>
      {current ? (
        <div className="mt-5 space-y-4" key={current.turnId}>
          <CodeRefList label="Code this question is about" values={current.citations} repo={repo} />
        </div>
      ) : (
        <SlowReply key={answeredCount} onResend={onResend} />
      )}
    </section>
  )
}

function Waiting({
  lastAnswer,
  movingOn,
}: {
  lastAnswer: string | null
  /** The interviewer has said so already. */
  movingOn: boolean
}) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <Working className="text-lg">
      {waitingFor(lastAnswer, movingOn)}
      {/* Shown, not read out every second */}
      {seconds >= COUNT_FROM_S && (
        <span aria-hidden="true" className="tabular-nums">
          , {seconds} s
        </span>
      )}
    </Working>
  )
}

function waitingFor(lastAnswer: string | null, movingOn: boolean): string {
  if (lastAnswer === null) return 'Preparing the first question'
  if (movingOn || lastAnswer === SKIP || lastAnswer === '') return 'Preparing the next question'
  if (lastAnswer === EXPLAIN) return 'Putting the question in simpler words'
  return 'Thinking about what you said'
}

/** Appears only when a reply takes unusually long, with a way out if it got lost. */
function SlowReply({ onResend }: { onResend?: () => void }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (slow) return
    const timer = setTimeout(() => setSlow(true), SLOW_REPLY_S * 1000)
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

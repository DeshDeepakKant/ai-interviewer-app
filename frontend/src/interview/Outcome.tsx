import { Link } from 'react-router'
import type { InterviewDetail } from '../api/types'
import { buttonClass } from '../components/Button'
import { ErrorText, Working } from '../components/Feedback'
import { Stepper, type Step } from '../components/Stepper'
import { RetryScoring } from './RetryScoring'

/** After the last answer: how the scoring is going, then the way to the report. */
export function Outcome({
  interview,
  closing,
}: {
  interview: InterviewDetail
  /** The interviewer's last words. */
  closing: string | null
}) {
  const { status } = interview
  const ready = status === 'done'
  if (status === 'failed') {
    return (
      <section aria-label="Result" className="sheet p-(--pad)">
        <h2 role="status" className="text-[1.0625rem]">
          This interview could not be scored.
        </h2>
        <ErrorText error={interview.error ?? 'No reason was given. Your answers are kept.'} />
        <div className="mt-5">
          <RetryScoring interviewId={interview.id} variant="primary" />
        </div>
      </section>
    )
  }
  const steps: Step[] = [
    {
      title: 'Interview finished',
      text: 'Your answers are saved.',
      state: 'done',
    },
    {
      title: 'Scoring your answers',
      text: 'Each score needs your own words and a place in your code.',
      state: ready ? 'done' : 'current',
      action: !ready && <Working className="text-sm">This takes a minute or two</Working>,
    },
    {
      title: 'Report ready',
      text: ready
        ? 'Also in your list of interviews.'
        : 'It will be in your list of interviews, so you can leave this page.',
      state: ready ? 'done' : 'todo',
      action: ready && (
        <Link to={`/interviews/${interview.id}/report`} className={buttonClass('primary')}>
          Open report
        </Link>
      ),
    },
  ]
  return (
    <section aria-label="Result" className="sheet p-(--pad)">
      <p role="status" className="sr-only">
        {ready ? 'Your report is ready.' : 'Your answers are being scored.'}
      </p>
      {closing && <p className="mb-5 max-w-prose text-lg leading-snug font-[550]">{closing}</p>}
      <Stepper label="From your answers to the report" steps={steps} />
    </section>
  )
}

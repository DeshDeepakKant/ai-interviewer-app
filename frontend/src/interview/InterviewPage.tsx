import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { ApiError } from '../api/errors'
import { configQuery, interviewQuery } from '../api/queries'
import type { InterviewDetail } from '../api/types'
import { Button, buttonClass } from '../components/Button'
import { ErrorText, LoadError, Loading } from '../components/Feedback'
import { PageHeader } from '../components/Section'
import { enterFullscreen } from './fullscreen'
import { InterviewRoom } from './InterviewRoom'

const ALONE = 'mx-auto max-w-[40rem] px-4 py-8 sm:px-8 lg:pt-[14vh]'
const INTERVIEWS = { to: '/interviews', label: 'Interviews' }

export function InterviewPage() {
  const { interviewId = '' } = useParams()
  const interview = useQuery(interviewQuery(interviewId))
  if (interview.data) return <Interview key={interviewId} interview={interview.data} />
  if (interview.isPending) {
    return (
      <div className={ALONE}>
        <Loading>Loading the interview</Loading>
      </div>
    )
  }
  const missing = interview.error instanceof ApiError && interview.error.status === 404
  return (
    <div className={ALONE}>
      <PageHeader title="This interview could not be opened" />
      {missing ? (
        <>
          <ErrorText error={interview.error} />
          <Link to="/interviews" className={`mt-4 ${buttonClass()}`}>
            Back to interviews
          </Link>
        </>
      ) : (
        <LoadError error={interview.error} onRetry={() => void interview.refetch()} />
      )}
    </div>
  )
}

function Interview({ interview }: { interview: InterviewDetail }) {
  const [begun, setBegun] = useState(interview.status !== 'created')
  // Once begun it stays begun, however the stored status changes underneath
  if (begun) return <InterviewRoom interview={interview} />
  return <Ready interview={interview} onBegin={() => setBegun(true)} />
}

/** The click on Begin starts the clock, and lets the browser fill the screen and play sound. */
function Ready({ interview, onBegin }: { interview: InterviewDetail; onBegin: () => void }) {
  const minutes = Math.round(interview.time_limit_s / 60)
  const practice = interview.mode === 'practice'
  const voice = useQuery(configQuery).data?.voice_enabled ?? false
  const names = interview.project_names.join(', ')
  return (
    <div className={ALONE}>
      <PageHeader
        title={`${practice ? 'Practice on' : 'Interview about'} ${names}`}
        back={INTERVIEWS}
      />
      <div className="sheet p-(--pad)">
        <p className="text-[1.0625rem] font-[620]">
          You have {minutes} minutes. The clock starts when you press Begin.
        </p>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 marker:text-muted">
          <li>Have your code open. You may look things up at any time.</li>
          <li>“I don’t know” is a fair answer. What you would check next is a better one.</li>
          <li>
            The interviewer reads every question to you. Ask back when something is unclear, or ask
            to go on to the next one.
          </li>
          <li>
            {voice
              ? 'Your screen fills, and the camera and microphone turn on. Allow them if your browser asks, or type instead.'
              : 'Your screen fills, and the camera turns on. Allow it if your browser asks, or carry on without it.'}
          </li>
        </ul>
        <Button
          variant="primary"
          className="mt-6 min-w-40"
          onClick={() => {
            enterFullscreen()
            onBegin()
          }}
        >
          Begin
        </Button>
      </div>
    </div>
  )
}

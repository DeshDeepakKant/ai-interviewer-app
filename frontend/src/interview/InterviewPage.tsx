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

export function InterviewPage() {
  const { interviewId = '' } = useParams()
  const interview = useQuery(interviewQuery(interviewId))
  if (interview.isPending) return <Loading>Loading the interview</Loading>
  if (!interview.data) {
    const missing = interview.error instanceof ApiError && interview.error.status === 404
    return (
      <PageHeader title="This interview could not be opened">
        {missing ? (
          <>
            <ErrorText error={interview.error} />
            <Link to="/projects" className={`mt-4 ${buttonClass()}`}>
              Back to my projects
            </Link>
          </>
        ) : (
          <LoadError error={interview.error} onRetry={() => void interview.refetch()} />
        )}
      </PageHeader>
    )
  }
  return <Interview key={interviewId} interview={interview.data} />
}

function Interview({ interview }: { interview: InterviewDetail }) {
  const [begun, setBegun] = useState(interview.status !== 'created')
  // Once begun it stays begun, however the stored status changes underneath
  if (begun) return <InterviewRoom interview={interview} />
  return <Ready interview={interview} onBegin={() => setBegun(true)} />
}

function Ready({ interview, onBegin }: { interview: InterviewDetail; onBegin: () => void }) {
  const minutes = Math.round(interview.time_limit_s / 60)
  const practice = interview.mode === 'practice'
  const voice = useQuery(configQuery).data?.voice_enabled ?? false
  return (
    <>
      <PageHeader
        title={`${practice ? 'Practice on' : 'Interview about'} ${interview.project_names.join(', ')}`}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_25rem]">
        <ul className="sheet space-y-4 p-(--pad) text-lg">
          <li>
            Each question names the file and lines it is about. Keep your code open and look things
            up whenever you like.
          </li>
          <li>
            “I don’t know” is a fair answer. Saying what you would check next is a better one.
          </li>
          <li>
            The interview fills your screen, and your camera shows in a corner to check that you are
            there. The picture stays on your device: it is not recorded or sent.
          </li>
          {voice && (
            <li>
              Your microphone turns on by itself, so you can just speak. What you say is sent to
              Gnani.ai to be written down. You can turn the mic off and type instead.
            </li>
          )}
          <li>If your connection drops, this page reconnects and keeps what you typed.</li>
          <li>
            {practice
              ? 'After each answer you see what you covered and what you could add.'
              : 'The AI writes a report with a recommendation. A person reads it and decides.'}
          </li>
        </ul>
        <div className="act flex flex-col justify-between gap-8 p-(--pad)">
          <p className="text-2xl leading-tight font-[600] [font-stretch:112%]">
            You have {minutes} minutes. The clock starts when you press Begin.
          </p>
          <Button variant="primary" className="min-h-14 w-full text-lg" onClick={() => {
              enterFullscreen()
              onBegin()
            }}
          >
            Begin
          </Button>
        </div>
      </div>
    </>
  )
}

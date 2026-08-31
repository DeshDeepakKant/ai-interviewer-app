import { useQuery } from '@tanstack/react-query'
import { MessagesSquare } from 'lucide-react'
import { Link } from 'react-router'
import { interviewsQuery } from '../api/queries'
import type { Interview, InterviewStatus } from '../api/types'
import { buttonClass } from '../components/Button'
import { Chip, type ChipTone } from '../components/Chip'
import { EmptyState } from '../components/EmptyState'
import { LoadError, Loading } from '../components/Feedback'
import { ScoreMeter, ScoreText } from '../components/ScoreMeter'
import { PageHeader, Section } from '../components/Section'
import { count, formatDate, formatDuration, MODE_LABELS, STATUS_LABELS } from '../lib/format'

export function InterviewsPage() {
  const interviews = useQuery(interviewsQuery)
  const setUp = (
    <Link to="/interviews/new" className={buttonClass('primary')}>
      Set up interview
    </Link>
  )
  const empty = interviews.data?.length === 0
  return (
    <>
      <PageHeader title="Interviews" actions={!empty && setUp} />
      {interviews.isPending ? (
        <Loading>Loading your interviews</Loading>
      ) : !interviews.data ? (
        <LoadError error={interviews.error} onRetry={() => void interviews.refetch()} />
      ) : empty ? (
        <div className="sheet">
          <EmptyState icon={MessagesSquare} title="No interviews yet" action={setUp}>
            Choose an analysed project and answer questions about its code. A practice shows you
            after each answer what you could add.
          </EmptyState>
        </div>
      ) : (
        <Lists interviews={interviews.data} />
      )}
    </>
  )
}

function Lists({ interviews }: { interviews: Interview[] }) {
  const open = interviews.filter(isOpen)
  const finished = interviews.filter((interview) => !isOpen(interview))
  return (
    <div className="space-y-5">
      {open.length > 0 && <List title="To finish" interviews={open} />}
      {finished.length > 0 && <List title="Finished" interviews={finished} />}
    </div>
  )
}

const isOpen = ({ status }: Interview) => status === 'created' || status === 'active'

function List({ title, interviews }: { title: string; interviews: Interview[] }) {
  return (
    <Section title={title} flush>
      <ul className="divide-y divide-rule border-t border-rule">
        {interviews.map((interview) => (
          <Row key={interview.id} interview={interview} />
        ))}
      </ul>
    </Section>
  )
}

const ACTIONS: Record<InterviewStatus, { text: string; path?: string }> = {
  created: { text: 'Begin' },
  active: { text: 'Continue' },
  scoring: { text: 'See progress' },
  done: { text: 'Open report', path: '/report' },
  failed: { text: 'See what happened' },
}

const TONES: Record<InterviewStatus, ChipTone> = {
  created: 'person',
  active: 'person',
  scoring: 'plain',
  done: 'plain',
  failed: 'danger',
}

function Row({ interview }: { interview: Interview }) {
  const { status, overall } = interview
  const name = interview.project_names.join(', ')
  const action = ACTIONS[status]
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-6 gap-y-3 px-(--pad) py-4 lg:grid-cols-[minmax(0,1fr)_10rem_7rem_7rem_10.5rem]">
      <div className="col-span-2 min-w-0 lg:col-span-1">
        <h3 className="leading-snug">{name}</h3>
        <p className="text-sm text-muted">
          {MODE_LABELS[interview.mode]}, {formatDate(interview.created_at)}
        </p>
      </div>
      <p className={`text-sm text-muted ${status === 'done' ? '' : 'col-span-2 lg:col-span-1'}`}>
        {lengthOf(interview)}
        {status !== 'created' && (
          <span className="block">{count(interview.questions_answered, 'question')} answered</span>
        )}
      </p>
      <div className={status === 'done' ? 'w-28' : 'hidden lg:block'}>
        {status === 'done' && (
          <>
            <ScoreText value={overall} className="text-sm" />
            {overall !== null && <ScoreMeter value={overall} className="mt-1" />}
          </>
        )}
      </div>
      <p>
        <Chip tone={TONES[status]}>{STATUS_LABELS[status]}</Chip>
      </p>
      <Link
        to={`/interviews/${interview.id}${action.path ?? ''}`}
        className={`${buttonClass('secondary', 'sm')} justify-self-end`}
      >
        {action.text}
        <span className="sr-only">: {name}</span>
      </Link>
    </li>
  )
}

/** How long it took, or how long it may still take. */
function lengthOf({ status, started_at, ended_at, time_limit_s, time_left_s }: Interview): string {
  if (status === 'active') {
    return time_left_s > 0 ? `${formatDuration(time_left_s)} left` : 'Time is up'
  }
  if (started_at && ended_at) {
    return formatDuration((Date.parse(ended_at) - Date.parse(started_at)) / 1000)
  }
  return `Up to ${formatDuration(time_limit_s)}`
}

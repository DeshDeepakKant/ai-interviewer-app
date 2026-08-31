import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { interviewsQuery } from '../api/queries'
import type { Interview } from '../api/types'
import { buttonClass } from '../components/Button'
import { Chip } from '../components/Chip'
import { LoadError, Loading } from '../components/Feedback'
import { formatDateTime, MODE_LABELS, STATUS_LABELS } from '../lib/format'

const LINKS: Record<Interview['status'], { text: string; path: string }> = {
  created: { text: 'Begin', path: '' },
  active: { text: 'Continue', path: '' },
  scoring: { text: 'Follow progress', path: '' },
  done: { text: 'Read the report', path: '/report' },
  failed: { text: 'See what happened', path: '' },
}

const TONES = {
  created: 'plain',
  active: 'yours',
  scoring: 'plain',
  done: 'plain',
  failed: 'danger',
} as const satisfies Record<Interview['status'], string>

export function InterviewList() {
  const interviews = useQuery(interviewsQuery)
  if (interviews.isPending) return <Loading>Loading your interviews</Loading>
  if (!interviews.data) {
    return <LoadError error={interviews.error} onRetry={() => void interviews.refetch()} />
  }
  if (interviews.data.length === 0) {
    return <p className="text-muted">None yet. Your interviews and their reports will be here.</p>
  }
  return (
    <ul className="divide-y divide-rule">
      {interviews.data.map((interview) => {
        const link = LINKS[interview.status]
        const name = interview.project_names.join(', ')
        return (
          <li
            key={interview.id}
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4 first:pt-0 last:pb-0"
          >
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-[550]">{name}</span>
                <Chip tone={TONES[interview.status]}>{STATUS_LABELS[interview.status]}</Chip>
              </p>
              <p className="mt-0.5 text-sm text-muted">
                {MODE_LABELS[interview.mode]}, {formatDateTime(interview.created_at)}
              </p>
            </div>
            <Link
              to={`/interviews/${interview.id}${link.path}`}
              className={buttonClass(interview.status === 'active' ? 'primary' : 'secondary')}
            >
              {link.text}
              <span className="sr-only">: {name}</span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

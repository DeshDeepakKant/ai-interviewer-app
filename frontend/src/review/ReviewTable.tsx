import { ArrowDown, ArrowUp, ArrowUpDown, Check } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import type { ReviewerInterview } from '../api/types'
import { buttonClass } from '../components/Button'
import { Chip } from '../components/Chip'
import { ScoreMeter, ScoreText } from '../components/ScoreMeter'
import { RetryScoring } from '../interview/RetryScoring'
import { count, formatDate, formatDuration, STATUS_LABELS } from '../lib/format'
import { decisionLabel, DIMENSIONS, RECOMMENDATION_LABELS } from '../report/rubric'
import { needsDecision } from './reviews'

interface TableProps {
  interviews: ReviewerInterview[]
  sort: string
  onSort: (sort: string) => void
}

/** A table where there is room; elsewhere each row stacks and shows its own labels. */
export function ReviewTable({ interviews, sort, onSort }: TableProps) {
  const heading = 'px-3 py-2 font-[500] first:pl-(--pad) last:pr-(--pad)'
  return (
    <div className="@container">
      <table role="table" className="block w-full text-left @4xl:table">
        <thead
          role="rowgroup"
          className="hidden border-y border-rule bg-raised text-sm text-muted @4xl:table-header-group"
        >
          <tr role="row">
            <th role="columnheader" scope="col" className={heading}>
              Candidate and project
            </th>
            <SortHeading
              title="Date"
              className={heading}
              down="newest"
              up="oldest"
              sort={sort}
              onSort={onSort}
            />
            <SortHeading
              title="Score"
              className={heading}
              down="highest"
              up="lowest"
              sort={sort}
              onSort={onSort}
            />
            <th role="columnheader" scope="col" className={heading}>
              AI recommendation
            </th>
            <th role="columnheader" scope="col" className={heading}>
              Decision
            </th>
            <th role="columnheader" scope="col" className={heading}>
              <span className="sr-only">Report</span>
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="block divide-y divide-rule border-t border-rule @4xl:table-row-group @4xl:border-t-0">
          {interviews.map((interview) => (
            <Row key={interview.id} interview={interview} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Newest or highest on top, then turned around, then back to the order the list came in. */
function SortHeading({
  title,
  down,
  up,
  sort,
  onSort,
  className,
}: {
  title: string
  down: string
  up: string
  className: string
} & Pick<TableProps, 'sort' | 'onSort'>) {
  const Icon = sort === down ? ArrowDown : sort === up ? ArrowUp : ArrowUpDown
  return (
    <th
      role="columnheader"
      scope="col"
      aria-sort={sort === down ? 'descending' : sort === up ? 'ascending' : undefined}
      className={className}
    >
      <button
        type="button"
        onClick={() => onSort(sort === down ? up : sort === up ? '' : down)}
        className={`-mx-1.5 flex cursor-pointer items-center gap-1.5 rounded-chip px-1.5 py-0.5 hover:text-ink ${sort === down || sort === up ? 'text-ink' : ''}`}
      >
        {title}
        <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      </button>
    </th>
  )
}

function Row({ interview }: { interview: ReviewerInterview }) {
  const { recommendation, decision, status, overall, duration_s: duration } = interview
  const answers = count(interview.questions_answered, 'answer')
  return (
    <tr role="row" className="grid gap-x-8 gap-y-2 px-(--pad) py-4 @xl:grid-cols-2 @4xl:table-row @4xl:px-0 @4xl:py-0 @4xl:hover:bg-raised/50">
      <Cell>
        <p className="font-[600]">{interview.candidate_email}</p>
        <p className="line-clamp-2 text-sm text-muted">{interview.project_names.join(', ')}</p>
      </Cell>
      <Cell>
        <p className="@4xl:whitespace-nowrap">{formatDate(interview.created_at)}</p>
        <p className="text-sm text-muted">
          {duration === null ? answers : `${answers} in ${formatDuration(duration)}`}
        </p>
      </Cell>
      <Cell label={status === 'done' ? 'Score' : 'Status'}>
        {status !== 'done' ? (
          <>
            <Chip tone={status === 'failed' ? 'danger' : 'plain'}>
              {status === 'failed' ? 'Scoring failed' : STATUS_LABELS[status]}
            </Chip>
            {status === 'failed' && (
              <div className="mt-2">
                <RetryScoring interviewId={interview.id} of={interview.candidate_email} />
              </div>
            )}
          </>
        ) : overall === null ? (
          <ScoreText value={null} />
        ) : (
          <div className="max-w-36">
            <ScoreText value={overall} />
            <ScoreMeter value={overall} className="mt-1" />
            <p className="mt-1 text-sm whitespace-nowrap text-muted">
              {interview.areas_assessed} of {DIMENSIONS.length} areas
            </p>
          </div>
        )}
      </Cell>
      <Cell label="AI recommendation" empty={!recommendation}>
        {recommendation && RECOMMENDATION_LABELS[recommendation]}
      </Cell>
      <Cell label="Decision" empty={status !== 'done'}>
        {needsDecision(interview) && <Chip tone="person">Needs a decision</Chip>}
        {decision && (
          <span className="inline-flex items-center gap-1.5">
            <Check aria-hidden="true" className="size-4 text-pen" strokeWidth={2.5} />
            {decisionLabel(decision)}
          </span>
        )}
      </Cell>
      <Cell empty={status !== 'done'}>
        {status === 'done' && (
          <Link to={`/interviews/${interview.id}/report`} className={buttonClass('secondary', 'sm')}>
            Open report
            <span className="sr-only">: {interview.candidate_email}</span>
          </Link>
        )}
      </Cell>
    </tr>
  )
}

function Cell({
  label,
  empty = false,
  children,
}: {
  /** Shown on narrow screens, where there are no column headings. */
  label?: string
  /** Takes no room on narrow screens. */
  empty?: boolean
  children: ReactNode
}) {
  return (
    <td
      role="cell"
      className={`${empty ? 'hidden' : 'flex'} gap-4 @4xl:table-cell @4xl:px-3 @4xl:py-3.5 @4xl:align-top @4xl:first:pl-(--pad) @4xl:last:pr-(--pad) @4xl:last:text-right`}
    >
      {label && <span className="w-36 shrink-0 text-sm text-muted @4xl:hidden">{label}</span>}
      <div className="min-w-0">{children}</div>
    </td>
  )
}

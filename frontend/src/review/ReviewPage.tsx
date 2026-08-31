import { useInfiniteQuery } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'
import { reviewQuery } from '../api/queries'
import type { ReviewerInterview } from '../api/types'
import { Button, linkClass } from '../components/Button'
import { Chip } from '../components/Chip'
import { ErrorText, LoadError, Loading } from '../components/Feedback'
import { inputClass, Select } from '../components/Field'
import { PageHeader } from '../components/Section'
import { RetryScoring } from '../interview/RetryScoring'
import { formatDateTime, STATUS_LABELS } from '../lib/format'
import { decisionLabel, DECISIONS, RECOMMENDATION_LABELS } from '../report/rubric'

interface Filter {
  key: string
  label: string
  options: [value: string, label: string][]
  matches: (interview: ReviewerInterview, value: string) => boolean
}

const FILTERS: Filter[] = [
  {
    key: 'decision',
    label: 'Decision',
    options: [
      ['none', 'Needs a decision'],
      ...DECISIONS.map(({ value, done }): [string, string] => [value, done]),
    ],
    matches: ({ decision, status }, value) =>
      value === 'none' ? decision === null && status === 'done' : decision === value,
  },
  {
    key: 'recommendation',
    label: 'AI recommendation',
    options: Object.entries(RECOMMENDATION_LABELS),
    matches: ({ recommendation }, value) => recommendation === value,
  },
]

export function ReviewPage() {
  const interviews = useInfiniteQuery(reviewQuery)
  const loaded = interviews.data?.pages.flat()
  // Filters live in the URL, so Back from a report returns to the same list
  const [params, setParams] = useSearchParams()
  const search = params.get('q') ?? ''

  const setParam = (key: string, value: string) =>
    setParams(
      (previous) => {
        if (value) previous.set(key, value)
        else previous.delete(key)
        return previous
      },
      { replace: true },
    )

  const shown = loaded
    ?.filter((interview) =>
      FILTERS.every(({ key, matches }) => {
        const value = params.get(key)
        return !value || matches(interview, value)
      }),
    )
    .filter(({ candidate_email, project_names }) =>
      [candidate_email, ...project_names].join(' ').toLowerCase().includes(search.toLowerCase()),
    )
    .toSorted((a, b) => b.created_at.localeCompare(a.created_at))

  return (
    <>
      <PageHeader title="Reviews">
        <p className="mt-3 max-w-prose text-lg text-muted">
          The AI scores and recommends. Nothing happens to a candidate until you decide.
        </p>
      </PageHeader>

      <form
        role="search"
        aria-label="Filter interviews"
        onSubmit={(event) => event.preventDefault()}
        className="grid grid-cols-2 gap-x-3 gap-y-3 px-1 sm:px-2 md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)]"
      >
        <label className="col-span-2 md:col-span-1">
          <span className="text-sm text-muted">Candidate or project</span>
          <input
            type="search"
            className={`${inputClass} mt-1`}
            placeholder="Search…"
            value={search}
            onChange={(event) => setParam('q', event.target.value)}
          />
        </label>
        {FILTERS.map(({ key, label, options }) => (
          <label key={key}>
            <span className="text-sm text-muted">{label}</span>
            <Select
              className="mt-1"
              value={params.get(key) ?? ''}
              onChange={(event) => setParam(key, event.target.value)}
            >
              <option value="">All</option>
              {options.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </Select>
          </label>
        ))}
      </form>

      {interviews.isPending && <Loading>Loading interviews</Loading>}
      {interviews.error && !interviews.data && (
        <LoadError error={interviews.error} onRetry={() => void interviews.refetch()} />
      )}
      {loaded && shown && (
        <>
          <p role="status" className="px-1 pt-5 pb-2 text-sm text-muted sm:px-2">
            {shown.length} of {interviews.hasNextPage && 'the latest '}
            {loaded.length} interviews
          </p>
          {loaded.length === 0 && (
            <p className="sheet p-(--pad) text-muted">
              No interviews yet. They appear here as soon as a candidate starts one.
            </p>
          )}
          {loaded.length > 0 && shown.length === 0 && (
            <div className="sheet p-(--pad)">
              <p className="mb-4 text-muted">No interviews match these filters.</p>
              <Button onClick={() => setParams({}, { replace: true })}>Clear filters</Button>
            </div>
          )}
          {shown.length > 0 && <InterviewTable interviews={shown} />}
          {interviews.hasNextPage && (
            <div className="mt-4 px-1 sm:px-2">
              <Button
                busy={interviews.isFetchingNextPage}
                onClick={() => void interviews.fetchNextPage()}
              >
                Show older interviews
              </Button>
              {interviews.isFetchNextPageError && <ErrorText error={interviews.error} />}
            </div>
          )}
        </>
      )}
    </>
  )
}

/** A table on wide screens; on narrow ones each row stacks and shows its own labels. */
function InterviewTable({ interviews }: { interviews: ReviewerInterview[] }) {
  return (
    <div className="sheet px-(--pad) py-2 sm:py-4">
      <table role="table" className="block w-full text-left md:table">
        <thead role="rowgroup" className="sr-only md:not-sr-only md:table-header-group">
          <tr role="row" className="border-b border-rule text-sm text-muted">
            {['Candidate', 'AI recommendation', 'Decision'].map((heading) => (
              <th key={heading} role="columnheader" scope="col" className="py-2.5 pr-6 font-[450]">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup" className="block divide-y divide-rule md:table-row-group">
          {interviews.map((interview) => (
            <InterviewRow key={interview.id} interview={interview} />
          ))}
        </tbody>
      </table>
    </div>
  )
}

function InterviewRow({ interview }: { interview: ReviewerInterview }) {
  const { recommendation, decision, status } = interview
  const cell = 'block md:table-cell md:py-4 md:pr-6 md:align-top'
  const inlineLabel = 'text-sm text-muted md:hidden'
  return (
    <tr role="row" className="block space-y-1.5 py-4 md:table-row md:py-0">
      <td role="cell" className={cell}>
        {status === 'done' ? (
          <Link to={`/interviews/${interview.id}/report`} className={linkClass}>
            {interview.candidate_email}
          </Link>
        ) : (
          <span className="font-[550]">{interview.candidate_email}</span>
        )}
        <p>{interview.project_names.join(', ')}</p>
        <p className="text-sm text-muted">{formatDateTime(interview.created_at)}</p>
      </td>
      <td role="cell" className={cell}>
        <span className={inlineLabel}>AI recommendation: </span>
        {recommendation ? (
          <Chip>{RECOMMENDATION_LABELS[recommendation]}</Chip>
        ) : (
          <span className="text-sm text-muted">{STATUS_LABELS[status]}</span>
        )}
        {status === 'failed' && (
          <div className="mt-2">
            <RetryScoring interviewId={interview.id} of={interview.candidate_email} />
          </div>
        )}
      </td>
      <td role="cell" className={cell}>
        <span className={inlineLabel}>Decision: </span>
        {decision ? (
          <Chip tone="person" icon={Check}>
            {decisionLabel(decision)}
          </Chip>
        ) : status === 'done' ? (
          <Chip tone="yours">Yours to make</Chip>
        ) : (
          <span className="text-sm text-muted">Not yet</span>
        )}
      </td>
    </tr>
  )
}

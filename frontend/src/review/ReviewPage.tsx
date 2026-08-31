import { useInfiniteQuery } from '@tanstack/react-query'
import { ClipboardCheck, SearchX } from 'lucide-react'
import type { ReactNode } from 'react'
import { useSearchParams } from 'react-router'
import { reviewQuery } from '../api/queries'
import type { ReviewerInterview } from '../api/types'
import { Button } from '../components/Button'
import { EmptyState } from '../components/EmptyState'
import { ErrorText, LoadError, Loading } from '../components/Feedback'
import { inputClass, Select } from '../components/Field'
import { PageHeader, Section } from '../components/Section'
import { Stat, StatRow } from '../components/Stat'
import { count } from '../lib/format'
import { formatScore, MAX_SCORE } from '../lib/score'
import { ReviewTable } from './ReviewTable'
import { countUp, FILTERS, ORDER_OPTIONS, select } from './reviews'

export function ReviewPage() {
  const interviews = useInfiniteQuery(reviewQuery)
  const loaded = interviews.data?.pages.flat()
  return (
    <>
      <PageHeader title="Reviews">
        The AI scores and recommends. Nothing happens to a candidate until you decide.
      </PageHeader>
      {interviews.isPending && <Loading>Loading interviews</Loading>}
      {interviews.error && !loaded && (
        <LoadError error={interviews.error} onRetry={() => void interviews.refetch()} />
      )}
      {loaded?.length === 0 && (
        <div className="sheet">
          <EmptyState icon={ClipboardCheck} title="No interviews yet">
            They appear here as soon as a candidate starts one.
          </EmptyState>
        </div>
      )}
      {loaded && loaded.length > 0 && (
        <div className="space-y-6">
          <Totals interviews={loaded} partial={interviews.hasNextPage} />
          <InterviewPanel interviews={loaded} partial={interviews.hasNextPage}>
            {interviews.hasNextPage && (
              <div className="border-t border-rule px-(--pad) py-4">
                <Button
                  busy={interviews.isFetchingNextPage}
                  onClick={() => void interviews.fetchNextPage()}
                >
                  Show older interviews
                </Button>
                {interviews.isFetchNextPageError && <ErrorText error={interviews.error} />}
              </div>
            )}
          </InterviewPanel>
        </div>
      )}
    </>
  )
}

interface LoadedProps {
  interviews: ReviewerInterview[]
  /** There are older interviews that are not loaded. */
  partial: boolean
}

function Totals({ interviews, partial }: LoadedProps) {
  const { waiting, decided, running, scoring, failed, scored, average } = countUp(interviews)
  return (
    <div>
      <StatRow>
        <Stat label="Waiting for a decision" value={waiting} />
        <Stat label="Decided" value={decided} />
        <Stat
          label="In progress"
          value={running + scoring}
          note={
            [scoring > 0 && `${scoring} being scored`, failed > 0 && `${failed} could not be scored`]
              .filter(Boolean)
              .join(', ') || undefined
          }
        />
        <Stat
          label="Average score"
          value={
            average === null ? (
              'None yet'
            ) : (
              <>
                {formatScore(Number(average.toFixed(1)))}
                <span className="text-base font-[450] text-muted"> of {MAX_SCORE}</span>
              </>
            )
          }
          note={scored > 0 && `from ${count(scored, 'report')}`}
        />
      </StatRow>
      {partial && (
        <p className="mt-2 text-sm text-muted">
          These count the latest {interviews.length} interviews. Show older ones to count them too.
        </p>
      )}
    </div>
  )
}

function InterviewPanel({
  interviews,
  partial,
  children,
}: LoadedProps & { children: ReactNode }) {
  // Filters and order live in the URL, so Back from a report returns to the same list
  const [params, setParams] = useSearchParams()
  const setParam = (key: string, value: string) =>
    setParams(
      (previous) => {
        if (value) previous.set(key, value)
        else previous.delete(key)
        return previous
      },
      { replace: true },
    )
  const clearFilters = () =>
    setParams(
      (previous) => {
        for (const key of ['q', ...FILTERS.map(({ key }) => key)]) previous.delete(key)
        return previous
      },
      { replace: true },
    )
  const shown = select(interviews, params)
  const sort = params.get('sort') ?? ''

  return (
    <Section title="Interviews" flush className="overflow-hidden">
      <div className="@container">
        <form
          role="search"
          aria-label="Filter interviews"
          onSubmit={(event) => event.preventDefault()}
          className="grid grid-cols-2 gap-3 px-(--pad) pb-3 @2xl:grid-cols-4 @4xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)]"
        >
          <label className="col-span-2 @2xl:col-span-1">
            <span className="text-sm text-muted">Candidate or project</span>
            <input
              type="search"
              className={`${inputClass} mt-1`}
              placeholder="Search…"
              value={params.get('q') ?? ''}
              onChange={(event) => setParam('q', event.target.value)}
            />
          </label>
          {FILTERS.map(({ key, label, options }) => (
            <label key={key} className="min-w-0">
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
          {/* Where there is room, the column headings sort */}
          <label className="col-span-2 min-w-0 @2xl:col-span-1 @4xl:hidden">
            <span className="text-sm text-muted">Order</span>
            <Select
              className="mt-1"
              value={sort}
              onChange={(event) => setParam('sort', event.target.value)}
            >
              {ORDER_OPTIONS.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </label>
        </form>
      </div>
      <p role="status" className="px-(--pad) pb-3 text-sm text-muted">
        {shown.length} of {partial && 'the latest '}
        {count(interviews.length, 'interview')}
      </p>
      {shown.length > 0 ? (
        <ReviewTable interviews={shown} sort={sort} onSort={(value) => setParam('sort', value)} />
      ) : (
        <EmptyState
          icon={SearchX}
          title="No interviews match"
          action={<Button onClick={clearFilters}>Clear filters</Button>}
        />
      )}
      {children}
    </Section>
  )
}

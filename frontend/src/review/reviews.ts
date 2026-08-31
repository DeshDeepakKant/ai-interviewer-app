import type { ReviewerInterview } from '../api/types'
import { DECISIONS, RECOMMENDATION_LABELS } from '../report/rubric'

export const needsDecision = ({ status, decision }: ReviewerInterview) =>
  status === 'done' && decision === null

interface Filter {
  key: string
  label: string
  options: [value: string, label: string][]
  matches: (interview: ReviewerInterview, value: string) => boolean
}

export const FILTERS: Filter[] = [
  {
    key: 'decision',
    label: 'Decision',
    options: [
      ['none', 'Needs a decision'],
      ...DECISIONS.map(({ value, done }): [string, string] => [value, done]),
    ],
    matches: (interview, value) =>
      value === 'none' ? needsDecision(interview) : interview.decision === value,
  },
  {
    key: 'recommendation',
    label: 'AI recommendation',
    options: Object.entries(RECOMMENDATION_LABELS),
    matches: ({ recommendation }, value) => recommendation === value,
  },
]

type Compare = (a: ReviewerInterview, b: ReviewerInterview) => number

const newestFirst: Compare = (a, b) => b.created_at.localeCompare(a.created_at)

/** Interviews without a score come last, whichever way the scores are sorted. */
const byScore =
  (direction: 1 | -1): Compare =>
  (a, b) => {
    if (a.overall === null || b.overall === null) {
      return Number(a.overall === null) - Number(b.overall === null) || newestFirst(a, b)
    }
    return (a.overall - b.overall) * direction || newestFirst(a, b)
  }

/** Keyed by the `sort` in the address. */
const ORDERS: Record<string, { label: string; compare: Compare }> = {
  '': {
    label: 'Undecided first',
    compare: (a, b) => Number(needsDecision(b)) - Number(needsDecision(a)) || newestFirst(a, b),
  },
  newest: { label: 'Newest first', compare: newestFirst },
  oldest: { label: 'Oldest first', compare: (a, b) => newestFirst(b, a) },
  highest: { label: 'Highest score first', compare: byScore(-1) },
  lowest: { label: 'Lowest score first', compare: byScore(1) },
}

export const ORDER_OPTIONS = Object.entries(ORDERS).map(([value, { label }]) => ({ value, label }))

/** The interviews that match the filters in the address, in the order it asks for. */
export function select(interviews: ReviewerInterview[], params: URLSearchParams) {
  const search = (params.get('q') ?? '').trim().toLowerCase()
  const order = ORDERS[params.get('sort') ?? ''] ?? ORDERS['']
  return interviews
    .filter((interview) =>
      FILTERS.every(({ key, matches }) => {
        const value = params.get(key)
        return !value || matches(interview, value)
      }),
    )
    .filter(({ candidate_email, project_names }) =>
      [candidate_email, ...project_names].join(' ').toLowerCase().includes(search),
    )
    .toSorted(order?.compare)
}

export function countUp(interviews: ReviewerInterview[]) {
  const having = (...statuses: ReviewerInterview['status'][]) =>
    interviews.filter(({ status }) => statuses.includes(status)).length
  const scores = interviews.flatMap(({ overall }) => overall ?? [])
  return {
    waiting: interviews.filter(needsDecision).length,
    decided: interviews.filter(({ decision }) => decision !== null).length,
    running: having('created', 'active'),
    scoring: having('scoring'),
    failed: having('failed'),
    scored: scores.length,
    average: scores.length > 0 ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
  }
}

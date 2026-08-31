import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { REVIEW_PAGE } from '../api/queries'
import type { ReviewerInterview } from '../api/types'
import { aReviewerInterview, aUser } from '../test/fixtures'
import { callsTo, failure, mockApi, type ApiCall } from '../test/mockApi'
import { renderApp } from '../test/renderApp'

function open(interviews: ReviewerInterview[] | Response, path = '/review') {
  mockApi({
    'GET /auth/me': aUser({ role: 'reviewer' }),
    'GET /reviewer/interviews': interviews,
  })
  return renderApp(path)
}

const LIST = [
  aReviewerInterview({
    id: 'a',
    candidate_email: 'asha@example.com',
    created_at: '2026-07-10T14:00:00Z',
    overall: 2.4,
  }),
  aReviewerInterview({
    id: 'b',
    candidate_email: 'ben@example.com',
    created_at: '2026-07-12T14:00:00Z',
    decision: 'advance',
    overall: 3.4,
  }),
  aReviewerInterview({
    id: 'c',
    candidate_email: 'chen@example.com',
    created_at: '2026-07-11T14:00:00Z',
    status: 'scoring',
    recommendation: null,
    overall: null,
    areas_assessed: 0,
    duration_s: null,
  }),
]

const reportOf = (name: string) =>
  screen.findByRole('link', { name: `Open report: ${name}@example.com` })

const candidates = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => /\w+(?=@)/.exec(row.textContent)?.[0])

describe('review list', () => {
  it('links finished interviews to their reports', async () => {
    open(LIST)
    expect(await reportOf('asha')).toHaveAttribute('href', '/interviews/a/report')
    expect(screen.queryByRole('link', { name: /chen/ })).not.toBeInTheDocument()
    expect(screen.getByText('Being scored')).toBeInTheDocument()
  })

  it('shows the score, what it rests on and what is left to do', async () => {
    open(LIST)
    await reportOf('asha')
    const [waiting, decided, scoring] = screen.getAllByRole('row').slice(1)
    expect(waiting).toHaveTextContent('2.4 of 4')
    expect(waiting).toHaveTextContent('4 of 5 areas')
    expect(waiting).toHaveTextContent('6 answers in 15 min')
    expect(waiting).toHaveTextContent('Mixed')
    expect(waiting).toHaveTextContent('Needs a decision')
    expect(decided).toHaveTextContent('Advanced')
    expect(decided).not.toHaveTextContent('Needs a decision')
    expect(scoring).not.toHaveTextContent('Needs a decision')
    expect(scoring).not.toHaveTextContent('of 4')
  })

  it('adds up the interviews', async () => {
    open([...LIST, aReviewerInterview({ id: 'd', status: 'failed', overall: null })])
    await reportOf('asha')
    const figure = (label: string) => screen.getByText(label).parentElement
    expect(figure('Waiting for a decision')).toHaveTextContent('Waiting for a decision1')
    expect(figure('Decided')).toHaveTextContent('Decided1')
    expect(figure('In progress')).toHaveTextContent(
      'In progress11 being scored, 1 could not be scored',
    )
    expect(figure('Average score')).toHaveTextContent('2.9 of 4from 2 reports')
    expect(screen.queryByText(/These count the latest/)).not.toBeInTheDocument()
  })

  it('puts what needs a decision first, and sorts by date and score', async () => {
    const { user } = open(LIST)
    await reportOf('asha')
    expect(candidates()).toEqual(['asha', 'ben', 'chen'])

    await user.click(screen.getByRole('button', { name: 'Date' }))
    expect(candidates()).toEqual(['ben', 'chen', 'asha'])
    expect(screen.getByRole('columnheader', { name: 'Date' })).toHaveAttribute(
      'aria-sort',
      'descending',
    )
    expect(screen.getByTestId('path')).toHaveTextContent('/review?sort=newest')
    await user.click(screen.getByRole('button', { name: 'Date' }))
    expect(candidates()).toEqual(['asha', 'chen', 'ben'])
    await user.click(screen.getByRole('button', { name: 'Date' }))
    expect(candidates()).toEqual(['asha', 'ben', 'chen'])

    await user.click(screen.getByRole('button', { name: 'Score' }))
    expect(candidates()).toEqual(['ben', 'asha', 'chen'])
    // Without a score an interview is last in both directions
    await user.selectOptions(screen.getByLabelText('Order'), 'Lowest score first')
    expect(candidates()).toEqual(['asha', 'ben', 'chen'])
  })

  it('filters by decision and by text, and keeps the filters in the address', async () => {
    const { user } = open(LIST)
    await reportOf('asha')
    await user.selectOptions(screen.getByLabelText('Decision'), 'Needs a decision')
    expect(candidates()).toEqual(['asha'])
    expect(screen.getByTestId('path')).toHaveTextContent('/review?decision=none')

    await user.selectOptions(screen.getByLabelText('Decision'), 'All')
    await user.type(screen.getByLabelText('Candidate or project'), 'BEN')
    expect(candidates()).toEqual(['ben'])
  })

  it('offers to clear filters that match nothing, and keeps the order', async () => {
    const { user } = open(LIST, '/review?decision=reject&sort=oldest')
    await user.click(await screen.findByRole('button', { name: 'Clear filters' }))
    expect(candidates()).toEqual(['asha', 'chen', 'ben'])
    expect(screen.getByTestId('path')).toHaveTextContent('/review?sort=oldest')
  })

  it('loads older interviews on request', async () => {
    const latest = Array.from({ length: REVIEW_PAGE }, (_, n) =>
      aReviewerInterview({ id: `new-${n}`, candidate_email: `new${n}@example.com` }),
    )
    const older = [aReviewerInterview({ id: 'old', candidate_email: 'old@example.com' })]
    const calls = mockApi({
      'GET /auth/me': aUser({ role: 'reviewer' }),
      'GET /reviewer/interviews': ({ query }: ApiCall) => (query.has('before') ? older : latest),
    })
    const { user } = renderApp('/review?q=old')
    expect(await screen.findByText('0 of the latest 100 interviews')).toBeInTheDocument()
    expect(screen.getByText(/These count the latest 100 interviews/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show older interviews' }))
    expect(await reportOf('old')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show older interviews' })).not.toBeInTheDocument()
    expect(callsTo(calls, 'GET /reviewer/interviews')[1]?.query.get('before')).toBe('new-99')
  })

  it('offers to score a failed interview again', async () => {
    open([aReviewerInterview({ status: 'failed', recommendation: null })])
    expect(await screen.findByRole('button', { name: /^Score it again/ })).toBeInTheDocument()
  })

  it('leaves the decision and the recommendation empty until there is a report', async () => {
    open([aReviewerInterview({ status: 'active', recommendation: null, duration_s: null })])
    expect(await screen.findByText('In progress', { selector: 'td *' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Open report/ })).not.toBeInTheDocument()
  })

  it('explains an empty list, without filters for it', async () => {
    open([])
    expect(await screen.findByText('No interviews yet')).toBeInTheDocument()
    expect(within(screen.getByRole('main')).queryByRole('search')).not.toBeInTheDocument()
  })

  it('shows a load error with a retry', async () => {
    open(failure(403, 'Not allowed for your role'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Not allowed for your role')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})

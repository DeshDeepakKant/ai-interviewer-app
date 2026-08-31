import { screen } from '@testing-library/react'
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
  aReviewerInterview({ id: 'a', candidate_email: 'asha@example.com' }),
  aReviewerInterview({ id: 'b', candidate_email: 'ben@example.com', decision: 'advance' }),
  aReviewerInterview({
    id: 'c',
    candidate_email: 'chen@example.com',
    status: 'scoring',
    recommendation: null,
  }),
]

const candidates = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => /\w+(?=@)/.exec(row.textContent)?.[0])

describe('review list', () => {
  it('links finished interviews to their reports', async () => {
    open(LIST)
    expect(await screen.findByRole('link', { name: 'asha@example.com' })).toHaveAttribute(
      'href',
      '/interviews/a/report',
    )
    expect(screen.queryByRole('link', { name: 'chen@example.com' })).not.toBeInTheDocument()
    expect(screen.getByText('Being scored')).toBeInTheDocument()
  })

  it('filters by decision and by text, and keeps the filters in the address', async () => {
    const { user } = open(LIST)
    await screen.findByRole('link', { name: 'asha@example.com' })
    await user.selectOptions(screen.getByLabelText('Decision'), 'Needs a decision')
    expect(candidates()).toEqual(['asha'])
    expect(screen.getByTestId('path')).toHaveTextContent('/review?decision=none')

    await user.selectOptions(screen.getByLabelText('Decision'), 'All')
    await user.type(screen.getByLabelText('Candidate or project'), 'BEN')
    expect(candidates()).toEqual(['ben'])
  })

  it('offers to clear filters that match nothing', async () => {
    const { user } = open(LIST, '/review?decision=reject')
    await user.click(await screen.findByRole('button', { name: 'Clear filters' }))
    expect(candidates()).toHaveLength(3)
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
    await user.click(screen.getByRole('button', { name: 'Show older interviews' }))
    expect(await screen.findByRole('link', { name: 'old@example.com' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show older interviews' })).not.toBeInTheDocument()
    expect(callsTo(calls, 'GET /reviewer/interviews')[1]?.query.get('before')).toBe('new-99')
  })

  it('offers to score a failed interview again', async () => {
    open([aReviewerInterview({ status: 'failed', recommendation: null })])
    expect(await screen.findByRole('button', { name: /^Score it again/ })).toBeInTheDocument()
  })

  it('explains an empty list and a failed one', async () => {
    open([])
    expect(await screen.findByText(/No interviews yet/)).toBeInTheDocument()
  })

  it('shows a load error with a retry', async () => {
    open(failure(403, 'Not allowed for your role'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Not allowed for your role')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})

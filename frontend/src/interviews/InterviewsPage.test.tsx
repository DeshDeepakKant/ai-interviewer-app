import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Interview } from '../api/types'
import { anInterview, aUser } from '../test/fixtures'
import { failure, mockApi } from '../test/mockApi'
import { renderApp } from '../test/renderApp'

function open(interviews: unknown) {
  mockApi({ 'GET /auth/me': aUser(), 'GET /interviews': interviews })
  return renderApp('/interviews')
}

const region = (name: string) => screen.findByRole('region', { name })

describe('the list of interviews', () => {
  it('puts what is unfinished first, apart from the rest', async () => {
    open([
      anInterview({ id: 'a', status: 'done', overall: 2.4 }),
      anInterview({ id: 'b', status: 'active', questions_answered: 3, time_left_s: 600 }),
    ])
    const unfinished = await region('To finish')
    const finished = await region('Finished')
    expect(unfinished.compareDocumentPosition(finished)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(within(unfinished).getByRole('listitem')).toHaveTextContent('10 min left')
    expect(within(unfinished).getByRole('listitem')).toHaveTextContent('3 questions answered')
    expect(within(finished).getByRole('listitem')).toHaveTextContent('2.4 of 4')
  })

  it.each<[Partial<Interview>, string, string]>([
    [{ status: 'created', started_at: null }, 'Begin', '/interviews/interview-1'],
    [{ status: 'active' }, 'Continue', '/interviews/interview-1'],
    [{ status: 'scoring' }, 'See progress', '/interviews/interview-1'],
    [{ status: 'failed' }, 'See what happened', '/interviews/interview-1'],
    [{ status: 'done' }, 'Open report', '/interviews/interview-1/report'],
  ])('gives %o one action: %s', async (interview, action, to) => {
    open([anInterview(interview)])
    const link = await screen.findByRole('link', { name: `${action}: Job queue` })
    expect(link).toHaveAttribute('href', to)
  })

  it('says how long a finished one took, and when it has no score', async () => {
    open([
      anInterview({
        status: 'done',
        started_at: '2026-07-10T14:00:00Z',
        ended_at: '2026-07-10T14:18:00Z',
      }),
    ])
    const row = (await screen.findByRole('heading', { name: 'Job queue' })).closest('li')
    expect(row).toHaveTextContent('18 min')
    expect(row).toHaveTextContent('No score')
  })

  it('leads to the setup when there are none', async () => {
    open([])
    expect(await screen.findByText('No interviews yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Set up interview' })).toHaveAttribute(
      'href',
      '/interviews/new',
    )
  })

  it('can be loaded again after an error', async () => {
    let broken = true
    const { user } = open(() => (broken ? failure(500, 'Boom') : [anInterview()]))
    expect(await screen.findByRole('alert')).toHaveTextContent('Boom')
    broken = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('link', { name: /Continue/ })).toBeInTheDocument()
  })
})

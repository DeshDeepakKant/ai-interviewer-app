import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Project } from '../api/types'
import { aProject, aRepo, aUser } from '../test/fixtures'
import { callsTo, failure, mockApi, noContent } from '../test/mockApi'
import { renderApp } from '../test/renderApp'

function open(projects: Project[] | (() => unknown), routes: Record<string, unknown> = {}) {
  const calls = mockApi({
    'GET /auth/me': aUser(),
    'GET /resumes': [],
    'GET /projects': projects,
    ...routes,
  })
  return { calls, ...renderApp('/projects/project-1') }
}

const panel = (name: string) => screen.findByRole('region', { name })

describe('what the analysis found', () => {
  it('says for each claim whether it is in the code, where, and why not', async () => {
    const evidence = [{ path: 'worker/retry.py', start_line: 10, end_line: 24 }]
    open([
      aProject({
        claims: [
          { id: 'a', text: 'Built retries', kind: 'feature', status: 'supported', note: null, evidence },
          { id: 'b', text: 'Batching cut latency 40%', kind: 'metric', status: 'partial', note: 'The figure is not in the code.', evidence },
          { id: 'c', text: 'Ran 2 million jobs', kind: 'metric', status: 'unverified', note: null, evidence: [] },
        ],
      }),
    ])
    const claims = within(await panel('Resume claims'))
    expect(claims.getByText(/1 of 3 claims found in the code, 1 partly/)).toBeInTheDocument()
    const item = (text: string) => claims.getByText(text).closest('li') as HTMLElement
    expect(item('Built retries')).toHaveTextContent('Found in the code')
    expect(within(item('Built retries')).getByRole('link')).toHaveAttribute(
      'href',
      'https://github.com/asha/queue/blob/abc1234def/worker/retry.py#L10-L24',
    )
    expect(item('Batching cut latency 40%')).toHaveTextContent(/Partly found.*The figure is not in the code\./)
    expect(item('Ran 2 million jobs')).toHaveTextContent('Not found in the code')
  })

  it('shows the summary and the figures', async () => {
    open([aProject()])
    const code = await panel('What the code does')
    expect(code).toHaveTextContent('A job queue with retries.')
    expect(code).toHaveTextContent('Python, Redis')
    expect(screen.getByText('Files parsed').nextSibling).toHaveTextContent('42')
    expect(screen.getByText('Written by you').nextSibling).toHaveTextContent('83%')
    expect(screen.getByRole('link', { name: 'Set up interview' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Before an interview' })).not.toBeInTheDocument()
  })

  it.each([
    { chunks_indexed: 3000, note: /75% of its code was read/ },
    { chunks_indexed: 4000, note: null },
  ])('says so when only part of a repository was read: %o', async ({ chunks_indexed, note }) => {
    open([aProject({ repo: aRepo({ stats: { chunks_total: 4000, chunks_indexed } }) })])
    const code = await panel('What the code does')
    if (note) expect(code).toHaveTextContent(note)
    else expect(code).not.toHaveTextContent('of its code was read')
  })

  it('says that observations about a repository never affect a score', async () => {
    const signals = [{ kind: 'history', title: 'One large first commit', explanation: '90%.' }]
    open([aProject({ repo: aRepo({ signals }) })])
    const observations = await panel('Observations')
    expect(observations).toHaveTextContent('One large first commit')
    expect(observations).toHaveTextContent('They never affect a score')
  })

  it('explains what to do when none of the code is theirs', async () => {
    open([aProject({ repo: aRepo({ stats: { authored_share: 0 } }) })])
    expect(await screen.findByRole('link', { name: 'Add the email you commit with' })).toHaveAttribute('href', '/settings')
    expect(screen.getAllByRole('button', { name: 'Analyse again' })).toHaveLength(1)
    expect(screen.queryByRole('link', { name: 'Set up interview' })).not.toBeInTheDocument()
  })
})

describe('getting a project ready', () => {
  it('goes from no repository to a finished analysis', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let project = aProject({ repo: null })
    const linked = aRepo({ status: 'pending', commit_sha: null, summary: null, stats: {} })
    const { user, calls } = open(() => [project], {
      'POST /projects/project-1/repo': () => {
        project = { ...project, repo: linked }
        return linked
      },
      'POST /repos/repo-1/analyze': () => {
        project = { ...project, repo: { ...linked, status: 'queued' } }
        return project.repo
      },
    })
    const steps = within(await screen.findByRole('list', { name: 'Before an interview' }))
    const current = () => steps.getAllByRole('listitem').find((step) => step.getAttribute('aria-current'))
    expect(current()).toHaveTextContent('Add the repository')

    await user.type(screen.getByLabelText('GitHub URL'), 'https://github.com/asha/queue')
    await user.click(screen.getByRole('button', { name: 'Add repository' }))
    await user.click(await screen.findByRole('button', { name: 'Analyse code' }))
    expect(callsTo(calls, 'POST /projects/project-1/repo')[0]?.body).toEqual({ url: 'https://github.com/asha/queue' })
    expect(await screen.findByText(/Waiting for an analysis slot/)).toBeInTheDocument()
    expect(current()).toHaveTextContent('Analyse the code')

    project = { ...project, repo: { ...linked, status: 'running', stage: 'Parsing code' } }
    await act(() => vi.advanceTimersByTimeAsync(2100))
    expect(screen.getByText(/Parsing code/)).toBeInTheDocument()

    project = aProject()
    await act(() => vi.advanceTimersByTimeAsync(2100))
    expect(screen.getByText('A job queue with retries.')).toBeInTheDocument()
  })

  it('shows why an analysis failed and runs it again on request', async () => {
    const { user, calls } = open(
      [aProject({ repo: aRepo({ status: 'failed', error: 'Repo is private.' }) })],
      { 'POST /repos/repo-1/analyze': aRepo({ status: 'queued' }) },
    )
    expect(await screen.findByRole('alert')).toHaveTextContent('Repo is private.')
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(callsTo(calls, 'POST /repos/repo-1/analyze')).toHaveLength(1)
  })

  it('confirms a project that came from a resume', async () => {
    let project = aProject({ confirmed: false })
    const { user, calls } = open(() => [project], {
      'PATCH /projects/project-1': () => (project = { ...project, confirmed: true }),
    })
    await user.click(await screen.findByRole('button', { name: 'Confirm this is my project' }))
    expect(await screen.findByText('Confirmed by you')).toBeInTheDocument()
    expect(callsTo(calls, 'PATCH /projects/project-1')[0]?.body).toEqual({ confirmed: true })
  })
})

describe('managing a project', () => {
  it('changes the repository, after saying what that costs', async () => {
    const { user, calls } = open([aProject()], { 'POST /projects/project-1/repo': aRepo() })
    await user.click(await screen.findByRole('button', { name: 'Change repository' }))
    expect(screen.getByText('Changing it discards the current analysis.')).toBeInTheDocument()
    const url = screen.getByLabelText('GitHub URL')
    expect(url).toHaveValue('https://github.com/asha/queue')
    await user.clear(url)
    await user.type(url, 'https://github.com/asha/queue2')
    await user.click(screen.getByRole('button', { name: 'Change repository' }))
    await waitFor(() => expect(screen.queryByLabelText('GitHub URL')).not.toBeInTheDocument())
    expect(callsTo(calls, 'POST /projects/project-1/repo')[0]?.body).toEqual({ url: 'https://github.com/asha/queue2' })
    expect(screen.getByRole('button', { name: 'Change repository' })).toHaveFocus()
  })

  it('removes it only after a confirmation, then goes back to the list', async () => {
    let projects = [aProject()]
    const { user, calls } = open(() => projects, {
      'DELETE /projects/project-1': () => {
        projects = []
        return noContent()
      },
    })
    await user.click(await screen.findByRole('button', { name: 'Remove project' }))
    expect(callsTo(calls, 'DELETE /projects/project-1')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Remove it' }))
    expect(await screen.findByText('No projects yet')).toBeInTheDocument()
    expect(screen.getByTestId('path')).toHaveTextContent('/projects')
  })
})

it('says so when there is no such project', async () => {
  open([aProject({ id: 'another' })])
  expect(await screen.findByRole('heading', { name: 'This project was not found' })).toBeInTheDocument()
  expect(within(screen.getByRole('banner')).getByRole('link', { name: 'Projects' })).toHaveAttribute('href', '/projects')
})

it('can be loaded again after an error', async () => {
  let broken = true
  const { user } = open(() => (broken ? failure(500, 'Boom') : [aProject()]))
  broken = await screen.findByText('Boom').then(() => false)
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByRole('heading', { name: 'Job queue' })).toBeInTheDocument()
})

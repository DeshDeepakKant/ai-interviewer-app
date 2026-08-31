import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Claim } from '../api/types'
import { aProject, aRepo, aResume, aUser } from '../test/fixtures'
import { callsTo, failure, mockApi } from '../test/mockApi'
import { renderApp } from '../test/renderApp'

function open(routes: Record<string, unknown> = {}) {
  const calls = mockApi({
    'GET /auth/me': aUser(),
    'GET /resumes': [],
    'GET /projects': [],
    ...routes,
  })
  return { calls, ...renderApp('/projects') }
}

const claim = (id: string, status: Claim['status']): Claim => ({
  id,
  status,
  text: `Claim ${id}`,
  kind: 'feature',
  note: null,
  evidence: [],
})

const row = async (name: string) => {
  const link = await screen.findByRole('link', { name })
  return link.closest('li') as HTMLElement
}

describe('the list of projects', () => {
  it('says what each project needs and offers the one next action', async () => {
    open({
      'GET /projects': [
        aProject({ id: 'p1', name: 'Shop', repo: null, claims: [claim('a', 'unverified')] }),
        aProject({ id: 'p2', name: 'Parser', repo: aRepo({ status: 'pending' }) }),
        aProject({ id: 'p3', name: 'Crawler', repo: aRepo({ status: 'running', stage: 'Parsing code' }) }),
        aProject({ id: 'p4', name: 'Chess', repo: aRepo({ status: 'failed', error: 'Repo is private.' }) }),
        aProject({
          id: 'p5',
          name: 'Queue',
          claims: [claim('a', 'supported'), claim('b', 'supported'), claim('c', 'unverified')],
        }),
      ],
    })
    const shop = await row('Shop')
    expect(shop).toHaveTextContent('Needs a repository')
    expect(shop).toHaveTextContent('1 resume claim to check')
    expect(within(shop).getByRole('link', { name: /Add repository/ })).toHaveAttribute('href', '/projects/p1')

    expect(await row('Parser')).toHaveTextContent('Ready to analyse')
    expect(within(await row('Parser')).getByRole('button')).toHaveTextContent('Analyse code')

    expect(await row('Crawler')).toHaveTextContent(/Analysing.*Parsing code/)
    expect(within(await row('Crawler')).queryByRole('button')).not.toBeInTheDocument()

    expect(await row('Chess')).toHaveTextContent(/Analysis failed.*Repo is private\./)
    expect(within(await row('Chess')).getByRole('button')).toHaveTextContent('Try again')

    const queue = await row('Queue')
    expect(queue).toHaveTextContent('asha/queue')
    expect(queue).toHaveTextContent('Ready for an interview')
    expect(queue).toHaveTextContent('2 of 3 claims found in the code')
    expect(within(queue).getByRole('link', { name: /Set up interview/ })).toHaveAttribute(
      'href',
      '/interviews/new?project=p5',
    )
    // The newest is on top
    const list = within(screen.getByRole('list', { name: 'Projects' }))
    expect(list.getAllByRole('listitem')[0]).toBe(queue)
  })

  it('starts an analysis and follows it to the end', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let repo = aRepo({ status: 'pending', commit_sha: null, summary: null, stats: {} })
    const { user } = open({
      'GET /projects': () => [aProject({ repo })],
      'POST /repos/repo-1/analyze': () => (repo = { ...repo, status: 'queued' }),
    })
    await user.click(await screen.findByRole('button', { name: /Analyse code/ }))
    expect(await screen.findByText(/Waiting for an analysis slot/)).toBeInTheDocument()
    repo = aRepo()
    await act(() => vi.advanceTimersByTimeAsync(2100))
    expect(screen.getByText('Ready for an interview')).toBeInTheDocument()
  })

  it('shows in the row why an analysis could not be started', async () => {
    const { user } = open({
      'GET /projects': [aProject({ repo: aRepo({ status: 'pending' }) })],
      'POST /repos/repo-1/analyze': failure(409, 'Another of your projects is being analysed.'),
    })
    await user.click(await screen.findByRole('button', { name: /Analyse code/ }))
    expect(within(await row('Job queue')).getByRole('alert')).toHaveTextContent('Another of your projects')
  })

  it('does not offer an interview about code that is not theirs', async () => {
    open({ 'GET /projects': [aProject({ repo: aRepo({ stats: { authored_share: 0 } }) })] })
    const queue = await row('Job queue')
    expect(queue).toHaveTextContent('None of your code found')
    expect(within(queue).queryByRole('link', { name: /Set up interview/ })).not.toBeInTheDocument()
  })

  it('can be loaded again after an error', async () => {
    let broken = true
    const { user } = open({
      'GET /projects': () => (broken ? failure(500, 'Boom') : [aProject()]),
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('Boom')
    broken = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await row('Job queue')).toBeInTheDocument()
  })
})

describe('adding a project', () => {
  it('offers both ways when there are none yet', async () => {
    const { user } = open()
    expect(await screen.findByText('No projects yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Upload resume' })).toHaveAttribute('href', '/resume')

    await user.click(screen.getByRole('button', { name: 'Add project' }))
    expect(screen.getByLabelText('GitHub URL')).toHaveFocus()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('button', { name: 'Add project' })).toHaveFocus()
  })

  it('needs only a URL, and names the project after the repository', async () => {
    const projects = [aProject()]
    const { user, calls } = open({
      'GET /projects': () => projects,
      'POST /projects': () => {
        projects.push(aProject({ id: 'project-2', name: 'parser' }))
        return projects[1]
      },
    })
    await user.click(await screen.findByRole('button', { name: 'Add project' }))
    await user.type(screen.getByLabelText('GitHub URL'), 'https://github.com/asha/parser.git')
    await user.click(screen.getByRole('button', { name: 'Add project' }))
    expect(await row('parser')).toBeInTheDocument()
    expect(callsTo(calls, 'POST /projects').map(({ body }) => body)).toEqual([
      { name: 'parser', description: '', repo_url: 'https://github.com/asha/parser.git' },
    ])
    expect(screen.queryByLabelText('GitHub URL')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add project' })).toHaveFocus()
  })

  it('keeps the form and says why when the URL is refused', async () => {
    const { user } = open({ 'POST /projects': failure(422, 'Only public GitHub repositories') })
    await user.click(await screen.findByRole('button', { name: 'Add project' }))
    await user.type(screen.getByLabelText('GitHub URL'), 'https://example.com/x')
    await user.click(screen.getByRole('button', { name: 'Add project' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Only public GitHub repositories')
    expect(screen.getByLabelText('GitHub URL')).toHaveValue('https://example.com/x')
  })

  it('says that projects are on their way while a resume is read', async () => {
    open({ 'GET /resumes': [aResume({ status: 'parsing' })] })
    expect(await screen.findByText(/Reading your resume/)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('No projects yet')).not.toBeInTheDocument())
  })
})

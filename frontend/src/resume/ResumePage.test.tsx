import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { Resume } from '../api/types'
import { aProject, aResume, aUser } from '../test/fixtures'
import { callsTo, failure, mockApi } from '../test/mockApi'
import { renderApp } from '../test/renderApp'

function open(routes: Record<string, unknown> = {}) {
  const calls = mockApi({
    'GET /auth/me': aUser(),
    'GET /resumes': [],
    'GET /projects': [],
    ...routes,
  })
  return { calls, ...renderApp('/resume') }
}

const pdf = (size = 10) => new File([new Uint8Array(size)], 'asha.pdf', { type: 'application/pdf' })
const upload = () => screen.findByLabelText('Choose a PDF, or drop it here')
const pollOnce = () => act(() => vi.advanceTimersByTimeAsync(2100))

/** A server that keeps one resume, which is read when the test says so. */
function readingServer() {
  let resume: Resume | null = null
  return {
    finish: () => (resume = aResume({ status: 'parsed' })),
    routes: {
      'GET /resumes': () => (resume ? [resume] : []),
      'POST /resumes': () => (resume = aResume({ status: 'uploaded' })),
      'GET /projects': () => (resume?.status === 'parsed' ? [aProject({ repo: null })] : []),
    },
  }
}

describe('uploading', () => {
  it('follows a PDF until it is read, then says what its projects need', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const server = readingServer()
    const { user, calls } = open(server.routes)
    await user.upload(await upload(), pdf())
    expect(await screen.findByText(/Waiting to be read/)).toBeInTheDocument()
    expect((callsTo(calls, 'POST /resumes')[0]?.body as FormData).get('file')).toBeInstanceOf(File)

    server.finish()
    await pollOnce()
    expect(await screen.findByText(/1 project in your list still needs a repository/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open projects' })).toHaveAttribute('href', '/projects')
  })

  it('loads the new projects even when another page is open by then', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const server = readingServer()
    const { user, calls } = open(server.routes)
    await user.upload(await upload(), pdf())
    await screen.findByText(/Waiting to be read/)
    await user.click(screen.getByRole('link', { name: 'Settings' }))
    await screen.findByRole('heading', { name: 'Settings' })

    server.finish()
    await pollOnce()
    const reads = callsTo(calls, 'GET /resumes').length
    await user.click(screen.getByRole('link', { name: 'Projects' }))
    expect(await screen.findByRole('link', { name: 'Job queue' })).toBeInTheDocument()
    await pollOnce()
    await pollOnce()
    expect(callsTo(calls, 'GET /resumes').length).toBeLessThanOrEqual(reads + 1) // it stopped asking
  })

  it('rejects a file that is too large or not a PDF without uploading it', async () => {
    const { user, calls } = open()
    const input = await upload()
    await user.upload(input, pdf(6 * 1024 * 1024))
    expect(screen.getByRole('alert')).toHaveTextContent('That file is 6.0 MB. The limit is 5 MB.')

    input.removeAttribute('accept') // a file can still be dropped on the input
    await user.upload(input, new File(['x'], 'asha.docx', { type: 'application/msword' }))
    expect(screen.getByRole('alert')).toHaveTextContent('That file is not a PDF.')
    expect(callsTo(calls, 'POST /resumes')).toHaveLength(0)
  })

  it('shows why the server refused a file', async () => {
    const { user } = open({ 'POST /resumes': failure(422, 'The PDF is locked.') })
    await user.upload(await upload(), pdf())
    expect(await screen.findByRole('alert')).toHaveTextContent('The PDF is locked.')
  })
})

describe('the resumes', () => {
  it('shows the newest in full and the earlier ones by name and date only', async () => {
    const skills = ['Python', 'Redis']
    const { user } = open({
      'GET /projects': [aProject()],
      'GET /resumes': [
        aResume({ id: 'r3', filename: 'newest.pdf', skills }),
        aResume({ id: 'r2', filename: 'older.pdf', skills }),
        aResume({ id: 'r1', filename: 'oldest.pdf', skills }),
      ],
    })
    const current = await screen.findByRole('region', { name: 'newest.pdf' })
    expect(within(current).getAllByRole('listitem').map((item) => item.textContent)).toEqual(skills)
    expect(screen.getAllByText('Python')).toHaveLength(1)
    expect(screen.getByText('older.pdf')).not.toBeVisible()

    await user.click(screen.getByText('Earlier uploads (2)'))
    expect(screen.getByText('older.pdf').closest('li')).toHaveTextContent(/^older\.pdf.*2026$/)
  })

  it('shows why the newest could not be read', async () => {
    open({ 'GET /resumes': [aResume({ status: 'failed', error: 'The PDF has no text.' })] })
    expect(await screen.findByRole('alert')).toHaveTextContent('The PDF has no text.')
  })

  it('offers the way without a resume on a first visit', async () => {
    open()
    expect(await screen.findByRole('link', { name: 'Add a project by its GitHub URL' })).toHaveAttribute('href', '/projects')
    expect(screen.queryByText(/Earlier uploads/)).not.toBeInTheDocument()
  })

  it('can be loaded again after an error', async () => {
    let broken = true
    const { user } = open({ 'GET /resumes': () => (broken ? failure(500, 'Boom') : []) })
    expect(await screen.findByRole('alert')).toHaveTextContent('Boom')
    broken = false
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Upload your resume' })).toBeInTheDocument())
  })
})

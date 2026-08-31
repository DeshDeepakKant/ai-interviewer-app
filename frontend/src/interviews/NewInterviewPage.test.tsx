import { act, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FakeAudioContext, FakeMediaRecorder, stubMicrophone } from '../test/fakeRecorder'
import { anInterview, aProject, aRepo, aUser } from '../test/fixtures'
import { callsTo, failure, mockApi } from '../test/mockApi'
import { renderApp } from '../test/renderApp'

const VOICE = { 'GET /config': { demo_mode: false, voice_enabled: true, data_sent_to: [] } }

function open(routes: Record<string, unknown> = {}, path = '/interviews/new') {
  const calls = mockApi({
    'GET /auth/me': aUser(),
    'GET /projects': [aProject()],
    'GET /interviews': [],
    ...routes,
  })
  return { calls, ...renderApp(path) }
}

const next = () => screen.getByRole('button', { name: 'Continue' })
const currentStep = () =>
  within(screen.getByRole('list', { name: 'Steps to set up an interview' }))
    .getAllByRole('listitem')
    .findIndex((item) => item.getAttribute('aria-current') === 'step') + 1

async function goToDevices(user: ReturnType<typeof open>['user']) {
  await screen.findByRole('checkbox')
  await user.click(next())
  await user.click(next())
}

describe('setting up an interview', () => {
  it('goes through three steps and creates what was chosen', async () => {
    const created = anInterview({ status: 'created', mode: 'practice' })
    const { user, calls } = open({
      'GET /projects': [aProject(), aProject({ id: 'project-2', name: 'Parser' })],
      'POST /interviews': created,
      'GET /interviews/interview-1': { ...created, turns: [] },
    })
    await screen.findByRole('checkbox', { name: /Parser/ })
    await user.click(next())
    expect(screen.getByRole('alert')).toHaveTextContent('Choose at least one project.')
    await user.click(screen.getByRole('checkbox', { name: /Job queue/ }))
    await user.click(next())

    expect(currentStep()).toBe(2)
    expect(screen.getByRole('radio', { name: /30 minutes/ })).toBeChecked()
    expect(screen.getByText('Up to 10 topics. Recommended')).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: /Practice/ }))
    await user.click(screen.getByRole('radio', { name: /15 minutes/ }))
    await user.click(next())

    expect(currentStep()).toBe(3)
    expect(screen.getByText('Practice, 15 minutes')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Start interview' }))
    expect(await screen.findByRole('button', { name: 'Begin' })).toBeInTheDocument()
    expect(callsTo(calls, 'POST /interviews')[0]?.body).toEqual({
      project_ids: ['project-1'],
      mode: 'practice',
      time_limit_s: 900,
    })
  })

  it('has a single project chosen already, and lets an earlier step be changed', async () => {
    const { user } = open()
    expect(await screen.findByRole('checkbox', { name: /Job queue/ })).toBeChecked()
    await user.click(next())
    await user.click(screen.getByRole('button', { name: 'Change: Choose projects' }))
    expect(currentStep()).toBe(1)
    expect(screen.getByRole('checkbox', { name: /Job queue/ })).toBeChecked()
  })

  it.each([
    ['project-2', ['Parser']],
    ['project-3', []],
    ['nonsense', []],
  ])('opened for %s, has chosen %j', async (id, expected) => {
    open(
      {
        'GET /projects': [
          aProject(),
          aProject({ id: 'project-2', name: 'Parser' }),
          aProject({ id: 'project-3', name: 'Unread', repo: null }),
        ],
      },
      `/interviews/new?project=${id}`,
    )
    await screen.findByRole('checkbox', { name: /Parser/ })
    const chosen = screen.queryAllByRole('checkbox', { checked: true })
    expect(chosen.map((box) => box.closest('label')?.querySelector('span span')?.textContent)).toEqual(
      expected,
    )
  })

  it('lists projects that are not ready with what they need', async () => {
    open({
      'GET /projects': [
        aProject({ id: 'p1', name: 'Ready', confirmed: false }),
        aProject({ id: 'p2', name: 'Not mine', repo: aRepo({ stats: { authored_share: 0 } }) }),
        aProject({ id: 'p3', name: 'No code', repo: null }),
      ],
    })
    expect(await screen.findByRole('checkbox', { name: /Ready/ })).toBeEnabled()
    expect(screen.getAllByRole('checkbox')).toHaveLength(1)
    const missing = screen.getByRole('link', { name: 'No code' })
    expect(missing).toHaveAttribute('href', '/projects/p3')
    expect(missing.closest('li')).toHaveTextContent('Needs a repository')
    expect(screen.getByRole('link', { name: 'Not mine' }).closest('li')).toHaveTextContent(
      'None of your code found',
    )
  })

  it('explains what is missing when no project is ready', async () => {
    open({ 'GET /projects': [aProject({ repo: aRepo({ status: 'failed' }) })] })
    expect(await screen.findByText('No project is ready yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Job queue' })).toHaveAttribute(
      'href',
      '/projects/project-1',
    )
    expect(screen.queryByRole('button', { name: 'Continue' })).not.toBeInTheDocument()
  })

  it('leads to the projects when there are none', async () => {
    open({ 'GET /projects': [] })
    expect(await screen.findByRole('link', { name: 'Go to projects' })).toHaveAttribute(
      'href',
      '/projects',
    )
  })

  it('shows why an interview could not be created', async () => {
    const { user } = open({ 'POST /interviews': failure(409, 'Analyse the repository first') })
    await goToDevices(user)
    await user.click(screen.getByRole('button', { name: 'Start interview' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Analyse the repository first')
  })
})

describe('checking the devices', () => {
  it('shows that the microphone hears something, and lets go of it afterwards', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    FakeMediaRecorder.install()
    FakeAudioContext.install()
    const { track, getUserMedia } = stubMicrophone()
    const { user } = open(VOICE)
    await goToDevices(user)
    expect(getUserMedia).not.toHaveBeenCalled()

    await user.click(await screen.findByRole('button', { name: 'Check microphone' }))
    expect(await screen.findByText('Say something. The bars should move.')).toBeInTheDocument()
    FakeAudioContext.level = 0.2
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(screen.getByText('We can hear you.')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(track.stop).toHaveBeenCalled()
  })

  it('says why the camera does not work, and still lets the interview start', async () => {
    stubMicrophone(new DOMException('no', 'NotAllowedError'))
    const { user } = open()
    await goToDevices(user)
    await user.click(screen.getByRole('button', { name: 'Check camera' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Camera access was refused')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start interview' })).not.toHaveAttribute(
      'aria-disabled',
    )
  })

  it('has no microphone to check when voice is off', async () => {
    const { user, calls } = open()
    await goToDevices(user)
    await waitFor(() => expect(callsTo(calls, 'GET /config')).toHaveLength(1))
    expect(screen.queryByRole('button', { name: 'Check microphone' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check camera' })).toBeInTheDocument()
  })
})

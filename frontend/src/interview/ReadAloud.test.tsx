import { act, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeAudioContext, FakeMediaRecorder, stubMicrophone, stubPlayback } from '../test/fakeRecorder'
import { FakeSocket } from '../test/fakeSocket'
import { anInterviewDetail, aProject, aQuestion, aUser } from '../test/fixtures'
import { callsTo, failure, mockApi } from '../test/mockApi'
import { renderApp } from '../test/renderApp'

const TRANSCRIBE = 'POST /voice/transcribe'
const SYNTHESIZE = 'POST /voice/synthesize'
const HEARD = { text: 'it backs off exponentially', confidence: 0.82 }

/** Opens the interview page with voice on and the socket connected. */
async function join(routes: Record<string, unknown> = {}) {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  FakeSocket.install()
  FakeMediaRecorder.install()
  FakeAudioContext.install()
  stubMicrophone()
  const calls = mockApi({
    'GET /config': { demo_mode: false, voice_enabled: true },
    'GET /auth/me': aUser(),
    'GET /projects': [aProject()],
    'GET /interviews/interview-1': anInterviewDetail(),
    [TRANSCRIBE]: HEARD,
    ...routes,
  })
  const { user, queryClient } = renderApp('/interviews/interview-1')
  await waitFor(() => expect(FakeSocket.all).toHaveLength(1))
  FakeSocket.latest.accept()
  return { user, calls, queryClient }
}

const answerBox = () => screen.getByRole('textbox', { name: 'Your answer' })
const sendButton = () => screen.getByRole('button', { name: 'Send answer' })

beforeEach(() => vi.spyOn(Math, 'random').mockReturnValue(0))

describe('reading the question aloud', () => {
  const speech = () => new Response('ID3', { headers: { 'Content-Type': 'audio/mpeg' } })

  it('reads the question only when asked, and can stop', async () => {
    const playback = stubPlayback()
    const { user, calls } = await join({ [SYNTHESIZE]: speech })
    FakeSocket.latest.receive(aQuestion())

    const read = await screen.findByRole('button', { name: 'Read the question aloud' })
    expect(playback.played).toHaveLength(0)
    await user.click(read)

    const stop = await screen.findByRole('button', { name: 'Stop reading' })
    expect(callsTo(calls, SYNTHESIZE)).toMatchObject([
      { body: { text: 'Why does the worker retry?' } },
    ])
    expect(playback.played).toHaveLength(1)
    expect(playback.played[0]?.src).toBe('blob:speech')

    await user.click(stop)
    expect(playback.pause).toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Read the question aloud' })).toBeInTheDocument()
  })

  it('goes back to the start when it has finished, and replays without asking again', async () => {
    const playback = stubPlayback()
    const { user, calls } = await join({ [SYNTHESIZE]: speech })
    FakeSocket.latest.receive(aQuestion())
    await user.click(await screen.findByRole('button', { name: 'Read the question aloud' }))
    await screen.findByRole('button', { name: 'Stop reading' })

    act(() => {
      playback.played[0]?.dispatchEvent(new Event('ended'))
    })
    await user.click(screen.getByRole('button', { name: 'Read the question aloud' }))
    expect(playback.played).toHaveLength(2)
    expect(callsTo(calls, SYNTHESIZE)).toHaveLength(1)

    // The audio is let go once its question is answered
    await user.type(answerBox(), 'It backs off')
    await user.click(sendButton())
    expect(playback.revokeObjectURL).toHaveBeenCalledWith('blob:speech')
  })

  it('shows why the question could not be read', async () => {
    stubPlayback()
    const { user } = await join({
      [SYNTHESIZE]: failure(502, 'The speech service did not respond. You can type your answer instead.'),
    })
    FakeSocket.latest.receive(aQuestion())
    await user.click(await screen.findByRole('button', { name: 'Read the question aloud' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('The speech service did not respond')
    expect(screen.getByRole('button', { name: 'Read the question aloud' })).toBeInTheDocument()
  })
})

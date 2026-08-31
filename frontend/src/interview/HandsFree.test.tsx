import { act, cleanup, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { configQuery } from '../api/queries'
import {
  FakeAudioContext,
  FakeMediaRecorder,
  stubMicrophone,
  stubPlayback,
} from '../test/fakeRecorder'
import { FakeSocket } from '../test/fakeSocket'
import { anInterviewDetail, aProject, aQuestion, aUser } from '../test/fixtures'
import { callsTo, failure, mockApi } from '../test/mockApi'
import { renderApp } from '../test/renderApp'

const TRANSCRIBE = 'POST /voice/transcribe'
const HEARD = {
  text: 'it waits longer after every failure and then gives up',
  confidence: 0.82,
}

/** Opens the interview page with voice on and a question asked. */
async function join(routes: Record<string, unknown> = {}, refusal?: DOMException) {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  FakeSocket.install()
  FakeMediaRecorder.install()
  FakeAudioContext.install()
  const mic = stubMicrophone(refusal)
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
  act(() => {
    FakeSocket.latest.accept()
    FakeSocket.latest.receive(aQuestion())
  })
  return { user, calls, queryClient, mic }
}

const answerBox = () => screen.getByRole('textbox', { name: 'Your answer' })
const listening = () => screen.findByText('Listening')
const FINISHED = 'Sounds like you have finished.'
/** In small steps, so that React catches up between one timer and the next, as it does live. */
async function wait(ms: number) {
  for (let time = 0; time < ms; time += 100) await act(() => vi.advanceTimersByTimeAsync(100))
}

async function say(ms = 1000) {
  FakeAudioContext.level = 0.2
  await wait(ms)
  FakeAudioContext.level = 0
}

beforeEach(() => vi.spyOn(Math, 'random').mockReturnValue(0))

describe('answering by voice', () => {
  it('leaves the microphone alone when voice is switched off', async () => {
    const { queryClient } = await join({ 'GET /config': { demo_mode: false, voice_enabled: false } })
    await waitFor(() => expect(queryClient.getQueryData(configQuery.queryKey)).toBeDefined())

    expect(screen.queryByRole('button', { name: /Turn mic/ })).not.toBeInTheDocument()
    expect(FakeMediaRecorder.all).toHaveLength(0)
  })

  it('writes down speech at a pause and sends it once the answer is finished', async () => {
    const { calls } = await join()
    await listening()

    await say()
    await wait(1600)
    await waitFor(() => expect(answerBox()).toHaveValue(HEARD.text))
    expect(callsTo(calls, TRANSCRIBE)).toHaveLength(1)
    expect(FakeSocket.latest.answers).toEqual([])

    await wait(3600)
    expect(screen.getByText(FINISHED)).toBeInTheDocument()
    await wait(6000)
    expect(FakeSocket.latest.answers).toEqual([])
    await wait(2200)
    expect(FakeSocket.latest.answers).toMatchObject([
      { turn_id: 'turn-1', text: HEARD.text, spoken: true, stt_confidence: 0.82 },
    ])
  })

  it('joins what is said after a pause for thought', async () => {
    let next = 0
    const replies = [HEARD, { text: 'but only five times', confidence: 0.6 }]
    await join({ [TRANSCRIBE]: () => replies[next++] })
    await listening()

    await say()
    await wait(2000)
    await say()
    await wait(1600)

    await waitFor(() => expect(answerBox()).toHaveValue(`${HEARD.text} but only five times`))
    expect(FakeSocket.latest.answers).toEqual([])
  })

  it('does not send a short remark by itself', async () => {
    const { user } = await join({
      [TRANSCRIBE]: { text: 'yeah i can answer you', confidence: 0.9 },
    })
    await listening()
    await say()
    await wait(15_000)

    expect(screen.getByText('Press Send when you are done.')).toBeInTheDocument()
    expect(screen.queryByText(FINISHED)).not.toBeInTheDocument()
    expect(FakeSocket.latest.answers).toEqual([])
    await user.click(screen.getByRole('button', { name: 'Send answer' }))
    expect(FakeSocket.latest.answers).toMatchObject([{ spoken: true }])
  })

  it('says what the microphone is doing at every moment', async () => {
    let answer: (reply: unknown) => void = () => undefined
    const { user } = await join({
      [TRANSCRIBE]: () => new Promise((resolve) => (answer = resolve)),
    })
    await listening()
    await say(500)
    expect(screen.getByText('Hearing you')).toBeInTheDocument()
    await wait(1700)
    expect(screen.getByText('Writing down')).toBeInTheDocument()
    answer(HEARD)
    await listening()

    await user.click(screen.getByRole('button', { name: 'Send answer' }))
    expect(screen.getByText('Mic paused')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Turn mic off' }))
    expect(screen.getByText('Mic off')).toBeInTheDocument()
  })

  it.each([
    ['pressing Keep editing', 'button'],
    ['typing', 'typing'],
  ])('does not send by itself after %s', async (_, how) => {
    const { user } = await join()
    await listening()
    await say()
    await wait(5200)
    await screen.findByText(FINISHED)

    if (how === 'button') await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    else await user.type(answerBox(), ' with jitter')
    await wait(9000)

    expect(screen.queryByText(FINISHED)).not.toBeInTheDocument()
    expect(FakeSocket.latest.answers).toEqual([])
  })

  it('uploads nothing while there is only silence', async () => {
    const { calls } = await join()
    await listening()
    await wait(60_000)
    expect(callsTo(calls, TRANSCRIBE)).toHaveLength(0)
  })

  it('turns the microphone off and on again', async () => {
    const { user, mic } = await join()
    await listening()

    await user.click(screen.getByRole('button', { name: 'Turn mic off' }))
    expect(mic.track.stop).toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Turn mic on' }))
    expect(await listening()).toBeInTheDocument()
  })

  it('says why when the microphone is refused, and typing still works', async () => {
    const { user } = await join({}, new DOMException('no', 'NotAllowedError'))

    expect(await screen.findByText(/Microphone access was refused/)).toBeInTheDocument()
    await user.type(answerBox(), 'It waits')
    await user.click(screen.getByRole('button', { name: 'Send answer' }))
    expect(FakeSocket.latest.answers).toMatchObject([{ text: 'It waits', spoken: false }])
  })

  it('offers to try again when transcribing fails for a moment', async () => {
    let fail = true
    const { user } = await join({
      [TRANSCRIBE]: () => (fail ? failure(502, 'The speech service did not respond.') : HEARD),
    })
    await listening()
    await say()
    await wait(1600)

    const retry = await screen.findByRole('button', { name: 'Try transcribing again' })
    fail = false
    await user.click(retry)
    await waitFor(() => expect(answerBox()).toHaveValue(HEARD.text))
  })

  it('says so when the browser cannot record', async () => {
    await join()
    FakeMediaRecorder.supported = new Set()
    act(() => screen.getByRole('button', { name: 'Turn mic off' }).click())
    act(() => screen.getByRole('button', { name: 'Turn mic on' }).click())

    expect(await screen.findByText(/This browser cannot record audio/)).toBeInTheDocument()
  })

  it('lets go of the microphone when the page closes mid-sentence, and uploads nothing', async () => {
    const { calls, mic } = await join()
    await listening()
    await say()
    cleanup()
    await wait(2000)

    expect(mic.track.stop).toHaveBeenCalled()
    expect(callsTo(calls, TRANSCRIBE)).toHaveLength(0)
  })

  it('holds Send when a transcript takes the answer over the length limit', async () => {
    await join({ [TRANSCRIBE]: { text: 'x'.repeat(8001), confidence: null } })
    await listening()
    await say()
    await wait(12_000)

    expect(screen.getByText(/characters over the limit/)).toBeInTheDocument()
    expect(FakeSocket.latest.answers).toEqual([])
  })

  it('does not listen to the question being read out', async () => {
    const { user, calls } = await join({
      'POST /voice/synthesize': () => new Response('ID3', { headers: { 'Content-Type': 'audio/mpeg' } }),
    })
    stubPlayback()
    await listening()

    await user.click(screen.getByRole('button', { name: 'Read the question aloud' }))
    await screen.findByRole('button', { name: 'Stop reading' })
    expect(screen.getByText('Question being read')).toBeInTheDocument()
    await say()
    await wait(2000)

    expect(callsTo(calls, TRANSCRIBE)).toHaveLength(0)
  })
})

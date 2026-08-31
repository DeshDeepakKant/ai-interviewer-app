import { act, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InterviewDetail } from '../api/types'
import { FakeAudioContext, FakeMediaRecorder, stubMicrophone, stubPlayback } from '../test/fakeRecorder'
import { FakeSocket } from '../test/fakeSocket'
import { anInterview, anInterviewDetail, aProject, aQuestion, aTurn, aUser } from '../test/fixtures'
import { callsTo, failure, mockApi, type ApiCall } from '../test/mockApi'
import { renderApp } from '../test/renderApp'
import { ENCOURAGEMENT, TIME_WARNING } from './Pace'
import { inPhrases } from './speaker'
import { FAREWELL } from './useInterview'

const TRANSCRIBE = 'POST /voice/transcribe'
const SYNTHESIZE = 'POST /voice/synthesize'
const QUESTION = 'Why does the worker retry?'
const ANSWER = 'it waits longer after every failure and then gives up'

const speech = () => new Response('ID3', { headers: { 'Content-Type': 'audio/mpeg' } })

/** Opens the room with the interviewer's voice on. Each phrase plays until `finish` ends it. */
async function join(routes: Record<string, unknown> = {}, stored: Partial<InterviewDetail> = {}) {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  FakeSocket.install()
  FakeMediaRecorder.install()
  FakeAudioContext.install()
  stubMicrophone()
  const playback = stubPlayback()
  const calls = mockApi({
    'GET /config': { demo_mode: false, voice_enabled: true },
    'GET /auth/me': aUser(),
    'GET /projects': [aProject()],
    'GET /interviews/interview-1': anInterviewDetail(stored),
    [SYNTHESIZE]: speech,
    [TRANSCRIBE]: { text: ANSWER, confidence: 0.9 },
    ...routes,
  })
  const { user } = renderApp('/interviews/interview-1')
  await waitFor(() => expect(FakeSocket.all).toHaveLength(1))
  FakeSocket.latest.accept()
  return { user, calls, playback }
}

const said = (calls: ApiCall[]) => callsTo(calls, SYNTHESIZE).map(({ body }) => (body as { text: string }).text)
const question = () => screen.getByRole('region', { name: 'Current question' })
const answerBox = () => screen.getByRole('textbox', { name: 'Your answer' })
const stopButton = () => screen.findByRole('button', { name: 'Stop reading' })

async function wait(ms: number) {
  const step = ms > 10_000 ? 1000 : 100 // the clock of a question ticks once a second
  for (let time = 0; time < ms; time += step) await act(() => vi.advanceTimersByTimeAsync(step))
}

async function speak(ms = 1000) {
  FakeAudioContext.level = 0.2
  await wait(ms)
  FakeAudioContext.level = 0
}

/** The phrase that is being said comes to its end. */
async function finish({ played }: ReturnType<typeof stubPlayback>) {
  await act(async () => {
    played.at(-1)?.dispatchEvent(new Event('ended'))
    await vi.advanceTimersByTimeAsync(50)
  })
}

beforeEach(() => vi.spyOn(Math, 'random').mockReturnValue(0))

describe('the voice of the interviewer', () => {
  it('reads every question by itself, after what it has to say first', async () => {
    const { user, calls, playback } = await join()
    FakeSocket.latest.receive({ type: 'remark', text: 'Hello, let us begin.' })
    await stopButton()
    expect(question()).toHaveTextContent('Hello, let us begin.')

    FakeSocket.latest.receive(aQuestion({ remark: 'Hello, let us begin.' }))
    await wait(100)
    expect(said(calls)).toEqual(['Hello, let us begin.', QUESTION])
    expect(playback.played).toHaveLength(1) // one after the other
    await finish(playback)
    expect(playback.played).toHaveLength(2)
    await finish(playback)

    await user.type(answerBox(), 'It waits')
    await user.click(screen.getByRole('button', { name: 'Send answer' }))
    expect(question()).toHaveTextContent('Thinking about what you said')
    FakeSocket.latest.receive({ type: 'remark', text: 'I see.' })
    await wait(50)
    expect(question()).toHaveTextContent('I see.Preparing the next question')
    FakeSocket.latest.receive(
      aQuestion({ turn_id: 'turn-3', text: 'What if Redis is down?', remark: 'I see.' }),
    )
    await stopButton()
    expect(said(calls).slice(2)).toEqual(['I see.', 'What if Redis is down?'])
  })

  it('answers a doubt without asking the whole question again', async () => {
    const { user, calls, playback } = await join()
    FakeSocket.latest.receive(aQuestion())
    await stopButton()
    await finish(playback)
    await user.type(answerBox(), 'Which worker?')
    await user.click(screen.getByRole('button', { name: 'Send answer' }))
    FakeSocket.latest.receive(
      aQuestion({ turn_id: 'turn-3', followup: true, remark: 'The one that sends e-mails.' }),
    )
    await stopButton()

    expect(said(calls)).toEqual([QUESTION, 'The one that sends e-mails.'])
    expect(question()).toHaveTextContent('The one that sends e-mails.')
    expect(question()).toHaveTextContent(QUESTION)
    expect(question()).not.toHaveTextContent('Follow-up') // still the same one
  })

  it('asks again when they wanted to hear it once more, among other things', async () => {
    const { user, calls, playback } = await join()
    FakeSocket.latest.receive(aQuestion())
    await stopButton()
    await finish(playback)
    await user.type(answerBox(), 'please repeat it, can you see me')
    await user.click(screen.getByRole('button', { name: 'Send answer' }))
    FakeSocket.latest.receive(aQuestion({ turn_id: 'turn-3', followup: true, remark: 'Of course.' }))
    await stopButton()
    await finish(playback)
    expect(said(calls)).toEqual([QUESTION, 'Of course.']) // the question is still there from before
    expect(playback.played).toHaveLength(3)
  })

  it('does not listen to itself', async () => {
    const { calls, playback } = await join()
    FakeSocket.latest.receive(aQuestion())
    await stopButton()
    expect(screen.getByText('Interviewer speaking')).toBeInTheDocument()
    await speak()
    await wait(2000)
    expect(callsTo(calls, TRANSCRIBE)).toHaveLength(0)

    await finish(playback)
    expect(await screen.findByText('Listening')).toBeInTheDocument()
  })

  it('stops when asked to, reads again, and stays quiet once it is switched off', async () => {
    const { user, calls, playback } = await join()
    FakeSocket.latest.receive(aQuestion())
    await user.click(await stopButton())
    expect(playback.pause).toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Read again' }))
    await stopButton()
    expect(said(calls)).toEqual([QUESTION]) // kept from the first time

    await user.click(screen.getByRole('button', { name: 'Read every question aloud', pressed: true }))
    await user.click(screen.getByRole('button', { name: 'Skip question' }))
    FakeSocket.latest.receive(aQuestion({ turn_id: 'turn-3', text: 'What if Redis is down?' }))
    await wait(500)
    expect(said(calls)).toEqual([QUESTION])
    expect(localStorage.getItem('ai-interviewer.voice')).toBe('off')
  })

  it('waits for a click where the browser plays nothing without one', async () => {
    const { user, playback } = await join()
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValueOnce(
      new DOMException('no', 'NotAllowedError'),
    )
    FakeSocket.latest.receive(aQuestion())
    await user.click(await screen.findByRole('button', { name: 'Hear the question' }))
    await stopButton()
    expect(playback.played).toHaveLength(1)
  })

  it('goes on in writing when the voice fails', async () => {
    const { user } = await join({ [SYNTHESIZE]: failure(502, 'The speech service did not respond.') })
    FakeSocket.latest.receive(aQuestion())
    expect(await screen.findByText(/The voice is not working right now/)).toBeInTheDocument()
    await user.type(answerBox(), 'It waits')
    await user.click(screen.getByRole('button', { name: 'Send answer' }))
    expect(FakeSocket.latest.answers).toHaveLength(1)
  })

  it('reads only the question after the page was loaded again', async () => {
    const { calls } = await join({}, { turns: [aTurn({ remark: 'Hello, let us begin.' })] })
    await stopButton()
    FakeSocket.latest.receive(aQuestion({ remark: 'Hello, let us begin.' }))
    await wait(200)
    expect(said(calls)).toEqual([QUESTION])
  })

  it('says goodbye to whoever ends it too', async () => {
    const { user, calls } = await join({ 'POST /interviews/interview-1/end': anInterview({ status: 'scoring' }) })
    FakeSocket.latest.receive(aQuestion())
    await user.click(screen.getByRole('button', { name: 'End interview' }))
    await user.click(screen.getByRole('button', { name: 'End and score it' }))
    expect(await screen.findByText(FAREWELL)).toBeInTheDocument()
    await wait(100)
    expect(said(calls)).toContain(FAREWELL)
  })

  it('says a long text sentence by sentence, but no tiny pieces', () => {
    const long = 'Hello, I am your AI interviewer. We have 10 minutes to talk about your project. Okay. Let us begin with the first question.'
    expect(inPhrases(long)).toEqual([
      'Hello, I am your AI interviewer.',
      'We have 10 minutes to talk about your project.',
      'Okay. Let us begin with the first question.',
    ])
    expect(inPhrases('I see. Let us go on.')).toEqual(['I see. Let us go on.'])
  })

  it('says goodbye', async () => {
    const { calls } = await join()
    FakeSocket.latest.receive(aQuestion())
    FakeSocket.latest.receive({ type: 'ended', report_url: '/r', remark: 'Thank you for your time.' })
    await wait(200)
    expect(said(calls)).toContain('Thank you for your time.')
    expect(screen.getByText('Thank you for your time.')).toBeInTheDocument()
  })
})

describe('talking back', () => {
  async function listening(heard: string[]) {
    let next = 0
    const joined = await join({ [TRANSCRIBE]: () => ({ text: heard[next++], confidence: 0.9 }) })
    localStorage.setItem('ai-interviewer.voice', 'off')
    FakeSocket.latest.receive(aQuestion())
    await stopButton()
    await finish(joined.playback)
    await screen.findByText('Listening')
    return joined
  }

  it('sends a spoken doubt at once, and keeps the answer so far', async () => {
    await listening([ANSWER, 'do you mean the retry limit'])
    await speak()
    await wait(1700)
    await waitFor(() => expect(answerBox()).toHaveValue(ANSWER))
    await speak()
    await wait(1700)
    expect(screen.getByText('Asking: “do you mean the retry limit”')).toBeInTheDocument()
    await wait(1000)

    expect(FakeSocket.latest.answers).toMatchObject([
      { turn_id: 'turn-1', text: 'do you mean the retry limit', spoken: true },
    ])
    expect(answerBox()).toHaveValue(ANSWER)
  })

  it('takes what sounded like a doubt into the answer when they go on', async () => {
    await listening(['what is a retry', 'well it is trying again after a failure'])
    await speak()
    await wait(1600)
    await speak()
    await wait(1700)

    await waitFor(() =>
      expect(answerBox()).toHaveValue('what is a retry well it is trying again after a failure'),
    )
    expect(FakeSocket.latest.answers).toEqual([])
  })

  it('can be told that it was no doubt', async () => {
    const { user } = await listening(['what is a retry'])
    await speak()
    await wait(1700)
    await user.click(screen.getByRole('button', { name: 'It is part of my answer' }))
    await wait(1500)
    expect(answerBox()).toHaveValue('what is a retry')
    expect(FakeSocket.latest.answers).toEqual([])
  })

  it('reads the question again when asked to, without bothering the server', async () => {
    const { playback } = await listening(['can you repeat the question'])
    expect(playback.played).toHaveLength(1)
    await speak()
    await wait(1700)
    expect(playback.played).toHaveLength(2)
    await wait(3000)
    expect(FakeSocket.latest.answers).toEqual([])
    expect(answerBox()).toHaveValue('')
  })

  it('moves on soon after being asked to, with the answer so far', async () => {
    await listening(['next question please'])
    await speak()
    await wait(2800)
    expect(FakeSocket.latest.answers).toMatchObject([{ text: 'next question please' }])
  })
})

describe('the time for a question', () => {
  async function asked(time_s = 120) {
    const joined = await join()
    FakeSocket.latest.receive(aQuestion({ time_s }))
    await stopButton()
    await finish(joined.playback)
    return joined
  }

  it('offers help once when nothing happens for a while', async () => {
    const { calls } = await asked()
    await wait(41_000)
    expect(said(calls)).toEqual([QUESTION, ENCOURAGEMENT])
  })

  it('says when it is time to move on, then takes what there is', async () => {
    const { user, calls, playback } = await asked(60)
    await user.type(answerBox(), 'It waits')
    await wait(61_000)
    expect(said(calls)).toEqual([QUESTION, TIME_WARNING])
    await finish(playback)
    expect(screen.getByText(/What you have so far will be sent/)).toBeInTheDocument()

    await wait(31_000)
    expect(FakeSocket.latest.answers).toMatchObject([
      { turn_id: 'turn-1', text: 'It waits', out_of_time: true },
    ])
    expect(within(question()).getByText(/Thinking about what you said/)).toBeInTheDocument()
  })

  it('moves on without an answer too', async () => {
    const { playback } = await asked(60)
    await wait(41_000)
    await finish(playback)
    await wait(21_000)
    await finish(playback)
    await wait(31_000)
    expect(FakeSocket.latest.answers).toMatchObject([{ text: '', out_of_time: true }])
    expect(screen.getByText(/No answer before the time/)).toBeInTheDocument()
  })

  it('gives more time to whoever asks for it', async () => {
    const { user, playback } = await asked(60)
    await user.type(answerBox(), 'It waits')
    await wait(61_000)
    await finish(playback)
    await user.click(screen.getByRole('button', { name: 'More time' }))
    await wait(60_000)
    expect(screen.queryByText(/Next question in/)).not.toBeInTheDocument()
    expect(FakeSocket.latest.answers).toEqual([])
  })

  it('never cuts anybody off in mid-sentence', async () => {
    const { user, playback } = await asked(60)
    await user.type(answerBox(), 'It waits')
    await wait(61_000)
    await finish(playback)
    await wait(27_000)
    await speak(8000)
    expect(FakeSocket.latest.answers).toEqual([])
    expect(screen.getByText(/as soon as you pause/)).toBeInTheDocument()
    await wait(5000)
    expect(FakeSocket.latest.answers).toMatchObject([{ text: `It waits ${ANSWER}` }])
  })
})

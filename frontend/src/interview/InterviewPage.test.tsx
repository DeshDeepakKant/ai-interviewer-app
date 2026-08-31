import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { InterviewDetail } from '../api/types'
import { FakeSocket } from '../test/fakeSocket'
import { anInterviewDetail, aProject, aQuestion, aUser } from '../test/fixtures'
import { callsTo, failure, mockApi } from '../test/mockApi'
import { renderApp } from '../test/renderApp'

const GET = 'GET /interviews/interview-1'
const END = 'POST /interviews/interview-1/end'

/** Opens the interview page with the socket connected. `stored` is what REST returns. */
async function join(overrides: Partial<InterviewDetail> = {}) {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  FakeSocket.install()
  const server = { stored: anInterviewDetail(overrides) }
  const calls = mockApi({
    'GET /auth/me': aUser(),
    'GET /projects': [aProject()],
    [GET]: () => server.stored,
    [END]: () => {
      server.stored = { ...server.stored, status: 'scoring' }
      return server.stored
    },
  })
  const { user } = renderApp('/interviews/interview-1')
  await waitFor(() => expect(FakeSocket.all).toHaveLength(1))
  FakeSocket.latest.accept()
  return { user, calls, server }
}

const question = () => screen.getByRole('region', { name: 'Current question' })
const answerBox = () => screen.getByRole('textbox', { name: 'Your answer' })
const sendButton = () => screen.getByRole('button', { name: 'Send answer' })

beforeEach(() => vi.spyOn(Math, 'random').mockReturnValue(0))

describe('interview page', () => {
  it('starts the clock only when the candidate presses Begin', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    FakeSocket.install()
    mockApi({
      'GET /auth/me': aUser(),
      'GET /projects': [aProject()],
      [GET]: anInterviewDetail({ status: 'created', started_at: null }),
    })
    const { user } = renderApp('/interviews/interview-1')

    const begin = await screen.findByRole('button', { name: 'Begin' })
    expect(screen.getByText(/You have 30 minutes/)).toBeInTheDocument()
    expect(FakeSocket.all).toHaveLength(0)

    await user.click(begin)
    await waitFor(() => expect(FakeSocket.all).toHaveLength(1))
  })

  it('shows the question with its code references and difficulty', async () => {
    await join()
    FakeSocket.latest.receive(aQuestion())

    expect(question()).toHaveTextContent('Why does the worker retry?')
    const reference = within(question()).getByRole('link', { name: /worker\/retry\.py:10-24/ })
    expect(reference).toHaveAttribute(
      'href',
      'https://github.com/asha/queue/blob/abc1234def/worker/retry.py#L10-L24',
    )
    expect(screen.getByText('Difficulty 2 of 4')).toBeInTheDocument()
  })

  it('sends an answer for the current question and waits for the next one', async () => {
    const { user } = await join()
    FakeSocket.latest.receive(aQuestion())
    await user.type(answerBox(), '  It backs off  ')
    await user.click(sendButton())

    expect(FakeSocket.latest.answers).toEqual([
      {
        type: 'answer',
        turn_id: 'turn-1',
        text: 'It backs off',
        spoken: false,
        stt_confidence: null,
      },
    ])
    expect(question()).toHaveTextContent('Thinking about what you said')
    expect(answerBox()).toHaveValue('')

    FakeSocket.latest.receive(aQuestion({ turn_id: 'turn-3', text: 'What if Redis is down?' }))
    expect(question()).toHaveTextContent('What if Redis is down?')
    expect(screen.getByRole('region', { name: 'Earlier questions' })).toHaveTextContent(
      'It backs off',
    )
  })

  it('counts down and corrects itself from status messages', async () => {
    await join({ time_left_s: 600 })
    expect(await screen.findByRole('timer')).toHaveTextContent(/^(10:00|9:59)$/)
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(screen.getByRole('timer')).toHaveTextContent(/^8:5\d|9:00$/)

    FakeSocket.latest.receive({ type: 'status', time_left_s: 300, topics_covered: 2, topics_total: 4 })
    expect(screen.getByRole('timer')).toHaveTextContent('5:00')
    expect(screen.getByText('2 of 4 topics covered')).toBeInTheDocument()
  })

  it('gives a follow-up no number of its own', async () => {
    const { user } = await join()
    FakeSocket.latest.receive(aQuestion())
    expect(screen.getByText('Question 1')).toBeInTheDocument()
    expect(within(question()).queryByText('Follow-up')).not.toBeInTheDocument()

    await user.type(answerBox(), 'It backs off')
    await user.click(sendButton())
    FakeSocket.latest.receive(aQuestion({ turn_id: 'turn-3', text: 'How often?', followup: true }))
    expect(within(question()).getByText('Follow-up')).toBeInTheDocument()
    expect(screen.queryByText('Question 2')).not.toBeInTheDocument()

    await user.type(answerBox(), 'Five times')
    await user.click(sendButton())
    FakeSocket.latest.receive(aQuestion({ turn_id: 'turn-5', text: 'What about Redis?' }))
    expect(screen.getByText('Question 2')).toBeInTheDocument()
    expect(screen.getByText('Follow-up to question 1')).toBeInTheDocument()
  })

  it('asks for simpler words and keeps what was written so far', async () => {
    const { user } = await join()
    FakeSocket.latest.receive(aQuestion())
    await user.type(answerBox(), 'Half an answer')
    await user.click(screen.getByRole('button', { name: 'Explain the question' }))

    expect(FakeSocket.latest.answers).toMatchObject([
      { turn_id: 'turn-1', text: 'Could you explain the question in simpler words?', spoken: false },
    ])
    expect(answerBox()).toHaveValue('Half an answer')
    expect(question()).toHaveTextContent('Putting the question in simpler words')
  })

  it('skips a question at once when nothing was written', async () => {
    const { user } = await join()
    FakeSocket.latest.receive(aQuestion())
    await user.click(screen.getByRole('button', { name: 'Skip question' }))
    expect(FakeSocket.latest.answers).toMatchObject([
      { turn_id: 'turn-1', text: "I don't know. Next question, please." },
    ])
  })

  it('asks before skipping deletes a draft', async () => {
    const { user } = await join()
    FakeSocket.latest.receive(aQuestion())
    await user.type(answerBox(), 'Half an answer')
    await user.click(screen.getByRole('button', { name: 'Skip question' }))
    expect(FakeSocket.latest.answers).toEqual([])

    await user.click(screen.getByRole('button', { name: 'Keep answering' }))
    expect(answerBox()).toHaveValue('Half an answer')
    await user.click(screen.getByRole('button', { name: 'Skip question' }))
    await user.click(screen.getByRole('button', { name: 'Skip it' }))
    expect(FakeSocket.latest.answers).toHaveLength(1)
    expect(answerBox()).toHaveValue('')
    expect(answerBox()).toHaveFocus()
  })

  it('offers neither while there is no question', async () => {
    const { user } = await join()
    for (const name of ['Explain the question', 'Skip question']) {
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-disabled', 'true')
      await user.click(screen.getByRole('button', { name }))
    }
    expect(FakeSocket.latest.answers).toEqual([])
  })

  it('counts the wait once it takes a while', async () => {
    const { user } = await join()
    FakeSocket.latest.receive(aQuestion())
    await user.type(answerBox(), 'It backs off')
    await user.click(sendButton())
    expect(question()).not.toHaveTextContent(/\d s/)
    await act(() => vi.advanceTimersByTimeAsync(7000))
    expect(question()).toHaveTextContent(/Thinking about what you said, [67] s/)
  })

  it('keeps typed text and the question through a lost connection', async () => {
    const { user } = await join()
    FakeSocket.latest.receive(aQuestion())
    await user.type(answerBox(), 'Half an answer')

    FakeSocket.latest.drop()
    expect(screen.getByText(/Connection lost/)).toBeInTheDocument()
    expect(answerBox()).toHaveValue('Half an answer')
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true')
    await user.click(sendButton())
    expect(answerBox()).toHaveValue('Half an answer')

    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(FakeSocket.all).toHaveLength(2)
    FakeSocket.latest.accept()
    FakeSocket.latest.receive(aQuestion())
    expect(screen.queryByText(/Connection lost/)).not.toBeInTheDocument()
    expect(screen.getAllByText('Why does the worker retry?')).toHaveLength(1)

    await user.click(sendButton())
    expect(FakeSocket.latest.answers).toMatchObject([{ turn_id: 'turn-1', text: 'Half an answer' }])
  })

  it('shows an error from the server and gives the answer back', async () => {
    const { user } = await join()
    FakeSocket.latest.receive(aQuestion())
    await user.type(answerBox(), 'It backs off')
    await user.click(sendButton())
    FakeSocket.latest.receive({ type: 'error', code: 'llm', message: 'Please send that again.' })

    expect(screen.getByRole('alert')).toHaveTextContent('Please send that again.')
    expect(answerBox()).toHaveValue('It backs off')
  })

  it('keeps a half-written answer across a reload, until it is sent', async () => {
    const first = await join()
    expect(answerBox()).toHaveFocus()
    FakeSocket.latest.receive(aQuestion())
    await first.user.type(answerBox(), 'It backs off')
    cleanup()

    const { user } = await join()
    FakeSocket.latest.receive(aQuestion())
    expect(answerBox()).toHaveValue('It backs off')
    await user.click(sendButton())
    cleanup()

    await join()
    expect(answerBox()).toHaveValue('')
  })

  it('offers to send the answer again when no reply comes', async () => {
    const { user } = await join()
    FakeSocket.latest.receive(aQuestion())
    await user.type(answerBox(), 'It backs off')
    await user.click(sendButton())
    expect(screen.queryByText(/longer than usual/)).not.toBeInTheDocument()

    act(() => {
      vi.advanceTimersByTime(30_000)
    })
    await user.click(screen.getByRole('button', { name: 'Send my answer again' }))
    expect(FakeSocket.latest.answers).toHaveLength(2)
  })

  it('shows feedback in practice mode', async () => {
    const { user } = await join({ mode: 'practice' })
    FakeSocket.latest.receive(aQuestion())
    await user.type(answerBox(), 'It backs off')
    await user.click(sendButton())
    FakeSocket.latest.receive({
      type: 'feedback',
      turn_id: 'turn-1',
      covered_points: ['Exponential delay'],
      missing_points: ['Jitter'],
    })

    const feedback = screen.getByRole('region', { name: 'Feedback on your last answer' })
    expect(feedback).toHaveTextContent('You covered' + 'Exponential delay')
    expect(feedback).toHaveTextContent('You could add' + 'Jitter')
  })

  it('ends after a confirmation in the page, then links to the report', async () => {
    const { user, calls, server } = await join()
    FakeSocket.latest.receive(aQuestion())
    await user.click(screen.getByRole('button', { name: 'End interview' }))
    expect(callsTo(calls, END)).toHaveLength(0)
    expect(screen.getByRole('button', { name: 'Keep going' })).toHaveFocus()

    await user.click(screen.getByRole('button', { name: 'End and score it' }))
    expect(callsTo(calls, END)).toHaveLength(1)
    const steps = await screen.findByRole('list', { name: 'From your answers to the report' })
    expect(within(steps).getByText('Scoring your answers').closest('li')).toHaveAttribute(
      'aria-current',
      'step',
    )
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()

    server.stored = { ...server.stored, status: 'done' }
    await act(() => vi.advanceTimersByTimeAsync(2500))
    expect(screen.getByRole('link', { name: 'Open report' })).toHaveAttribute(
      'href',
      '/interviews/interview-1/report',
    )
    expect(FakeSocket.all).toHaveLength(1)
  })

  it('follows the server when it ends the interview, and ignores the URL it sends', async () => {
    const { server } = await join()
    server.stored = { ...server.stored, status: 'done' }
    FakeSocket.latest.receive({ type: 'ended', report_url: 'https://evil.example/', remark: null })
    await act(() => vi.advanceTimersByTimeAsync(2500))
    expect(screen.getByRole('link', { name: 'Open report' })).toHaveAttribute(
      'href',
      '/interviews/interview-1/report',
    )
  })

  it('leads back to the list when there is no such interview', async () => {
    mockApi({ 'GET /auth/me': aUser(), [GET]: failure(404, 'No such interview') })
    renderApp('/interviews/interview-1')
    expect(await screen.findByRole('alert')).toHaveTextContent('No such interview')
    expect(screen.getByRole('link', { name: 'Back to interviews' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })

  it('says why an interview failed', async () => {
    mockApi({
      'GET /auth/me': aUser(),
      'GET /projects': [],
      [GET]: anInterviewDetail({ status: 'failed', error: 'The scorer gave no valid output.' }),
    })
    renderApp('/interviews/interview-1')
    expect(await screen.findByText('This interview could not be scored.')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('The scorer gave no valid output.')
  })

  it('can score a failed interview again', async () => {
    let stored = anInterviewDetail({ status: 'failed', error: 'The AI budget is used up.' })
    const calls = mockApi({
      'GET /auth/me': aUser(),
      'GET /projects': [],
      [GET]: () => stored,
      'POST /interviews/interview-1/score': () => {
        stored = { ...stored, status: 'scoring', error: null }
        return stored
      },
    })
    const { user } = renderApp('/interviews/interview-1')
    await user.click(await screen.findByRole('button', { name: 'Score it again' }))
    expect(await screen.findByText('Your answers are being scored.')).toBeInTheDocument()
    expect(callsTo(calls, 'POST /interviews/interview-1/score')).toHaveLength(1)
  })

  it('renders untrusted text as text', async () => {
    await join()
    FakeSocket.latest.receive(aQuestion({ text: '<img src=x onerror=alert(1)>' }))
    expect(question()).toHaveTextContent('<img src=x onerror=alert(1)>')
    expect(document.querySelector('img')).toBeNull()
  })
})

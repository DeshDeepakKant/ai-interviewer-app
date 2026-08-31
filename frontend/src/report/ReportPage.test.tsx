import { screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Report, Role } from '../api/types'
import { aQuestionReview, aReport, asCandidateSees, aScore, aUser } from '../test/fixtures'
import { callsTo, failure, mockApi } from '../test/mockApi'
import { renderApp } from '../test/renderApp'

const REPORT = 'GET /interviews/interview-1/report'

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn() // jsdom does not implement it
})

function open(
  report: Report,
  role: Role = 'reviewer',
  routes: Record<string, unknown> = {},
  hash = '',
) {
  const calls = mockApi({
    'GET /auth/me': aUser({ role, email: `${role}@example.com` }),
    [REPORT]: report,
    ...routes,
  })
  return { calls, ...renderApp(`/interviews/interview-1/report${hash}`) }
}

const area = (name: string) => screen.findByRole('article', { name })
const panel = (name: string) => screen.findByRole('region', { name })
const answerIn = (text: string) => screen.getByText(text, { selector: 'details *' })

/** Two questions: the first with a follow-up, the second skipped. */
const QUESTIONS = [
  aQuestionReview(),
  aQuestionReview({
    turn_id: 'turn-3',
    followup: true,
    question: 'And when does it stop?',
    answer_turn_id: 'turn-4',
    answer: 'After five attempts',
    level: 2,
    comment: null,
  }),
  aQuestionReview({
    turn_id: 'turn-5',
    number: 2,
    topic: 'Tests',
    focus: 'debugging_and_testing',
    question: 'How do you test it?',
    answer_turn_id: 'turn-6',
    answer: 'Skip this one',
    outcome: 'skipped',
    level: null,
    covered_points: [],
    missing_points: [],
    comment: null,
  }),
]

describe('result', () => {
  it('names the session, and for a reviewer the candidate', async () => {
    open(aReport({ questions_asked: 7, questions_answered: 6 }))
    expect(await screen.findByRole('heading', { level: 1, name: 'Job queue' })).toBeInTheDocument()
    expect(screen.getByText('asha@example.com')).toBeInTheDocument()
    expect(screen.getByText(/15 min long\. 6 of 7 questions answered\./)).toBeInTheDocument()
    const main = within(screen.getByRole('main'))
    expect(main.getAllByRole('link', { name: 'Reviews' })).toHaveLength(2) // the menu and the way back
    expect(screen.queryByRole('link', { name: 'Practise again' })).not.toBeInTheDocument()
  })

  it('gives the score, its word and the headline', async () => {
    open(aReport({ overall: 2.4 }))
    const result = await panel('Result')
    expect(result).toHaveTextContent('2.4 of 4Partly shown')
    expect(result).toHaveTextContent('Explains the retry logic well.')
    expect(result).toHaveTextContent('AI recommendation Mixed')
  })

  it('says how much the score rests on', async () => {
    const skipped = aQuestionReview({ turn_id: 'turn-3', number: 2, outcome: 'skipped', level: null })
    open(aReport({ questions: [aQuestionReview(), skipped] }))
    expect(await panel('Result')).toHaveTextContent(
      'The average of 1 area. 4 of 5 could not be scored. 1 question skipped',
    )
  })

  it('says once that an AI wrote it and a person decides', async () => {
    const { unmount } = open(asCandidateSees(aReport()), 'candidate')
    expect(
      await screen.findByText('An AI wrote this report and it can be wrong. A person makes the decision.'),
    ).toBeInTheDocument()
    unmount()
    open(aReport({ mode: 'practice', can_review: false }), 'candidate')
    expect(
      await screen.findByText('An AI wrote this report and it can be wrong.'),
    ).toBeInTheDocument()
  })

  it('charts every area, linked to its evidence, and says why some have no score', async () => {
    const { user } = open(
      aReport({
        scores: [aScore(), aScore({ id: 's2', dimension: 'design_reasoning', flagged: true })],
        questions: QUESTIONS,
      }),
    )
    const chart = await screen.findByRole('list', { name: 'Scores by area' })
    const rows = within(chart).getAllByRole('listitem')
    expect(rows.map((row) => row.textContent)).toEqual([
      'Code understanding3 of 4',
      'Design reasoning3 of 4Evidence not verified',
      'Trade-offs and limitationsNot asked',
      'Debugging and testingSkipped',
      'Backing up claimsNot asked',
    ])
    await user.click(within(chart).getByRole('link', { name: /Design reasoning/ }))
    expect(screen.getByRole('heading', { name: 'Design reasoning' })).toHaveFocus()
  })

  it('says what to do when there is no score, instead of drawing empty bars', async () => {
    const empty = aReport({
      overall: null,
      headline: 'No question was answered.',
      summary: 'There is nothing to assess.',
      scores: [],
      strengths: [],
      improvements: [],
      questions_answered: 0,
      questions: [],
    })
    const { unmount } = open(empty)
    expect(await panel('Result')).toHaveTextContent('No scoreNo question was answered.')
    expect(screen.getByText(/Ask them to take another interview/)).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Scores by area' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Scores in detail' })).not.toBeInTheDocument()
    unmount()
    open(asCandidateSees(empty), 'candidate')
    expect(await screen.findByText(/answer even when you are unsure/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Practise again' })).toHaveAttribute(
      'href',
      '/interviews/new',
    )
  })

  it('links strengths and improvements to the answer they came from', async () => {
    const { user } = open(
      aReport({
        questions: QUESTIONS,
        improvements: [
          { text: 'Say when the retries stop', turn_id: 'turn-4' },
          { text: 'Name the limits', turn_id: null },
        ],
      }),
    )
    const improvements = within(await panel('What to improve'))
    expect(improvements.getByText('Name the limits')).toBeInTheDocument()
    await user.click(improvements.getByRole('link', { name: 'Find the answer in question 1' }))
    const answer = document.getElementById('turn-turn-4')
    expect(answer).toHaveTextContent('After five attempts')
    expect(answer).toHaveFocus()
    expect(answer?.closest('details')).toHaveAttribute('open')
  })
})

describe('scores in detail', () => {
  it('shows a score with its quote, code reference, rationale and confidence', async () => {
    const { user } = open(aReport())
    const score = await area('Code understanding')
    expect(score).toHaveTextContent('3 of 4Solid')
    expect(score).toHaveTextContent('Confidence 80%')
    expect(score).toHaveTextContent('it backs off exponentially')
    expect(score).toHaveTextContent('worker/retry.py:10-24')
    expect(score).toHaveTextContent('Explained the retry loop precisely.')
    expect(score).not.toHaveTextContent('Evidence not verified')
    await user.click(within(score).getByRole('link', { name: 'Find the answer in question 1' }))
    expect(document.getElementById('turn-turn-2')).toHaveFocus()
  })

  it('marks only the scores whose evidence was not verified', async () => {
    open(
      aReport({
        scores: [aScore(), aScore({ id: 's2', dimension: 'design_reasoning', flagged: true })],
      }),
    )
    expect(await area('Design reasoning')).toHaveTextContent('Evidence not verified')
    expect(await area('Code understanding')).not.toHaveTextContent('Evidence not verified')
  })

  it('lists the areas without a score with the reason, not as empty scores', async () => {
    open(aReport())
    const details = await panel('Scores in detail')
    expect(details).toHaveTextContent(
      'Debugging and testingNo question about testing was reached.',
    )
    expect(within(details).getAllByRole('article')).toHaveLength(1)
  })

  it('mentions speech only when answers were spoken', async () => {
    const { unmount } = open(aReport({ stt_used: true }))
    expect(await screen.findByText(/Fluency and accent are not scored/)).toBeInTheDocument()
    unmount()
    open(aReport())
    await area('Code understanding')
    expect(screen.queryByText(/Fluency and accent/)).not.toBeInTheDocument()
  })
})

describe('question by question', () => {
  it('shows each answer with its level and what it covered', async () => {
    open(aReport({ questions: [aQuestionReview({ topic: 'Job queue: Retries' })] }))
    const questions = await panel('Question by question')
    expect(questions).toHaveTextContent('1. Retries Design reasoning')
    expect(questions).toHaveTextContent('3 of 4')
    expect(questions).toHaveTextContent('Why does the worker retry?')
    expect(questions).toHaveTextContent('worker/retry.py:10-24')
    expect(questions).toHaveTextContent('CoveredRetries are for transient failures')
    expect(questions).toHaveTextContent('MissingRetries need a limit')
    expect(questions).toHaveTextContent('Explained why, not when it gives up.')
  })

  it('marks the words a score rests on in the answer', async () => {
    open(aReport())
    await panel('Question by question')
    expect(document.getElementById('turn-turn-2')?.querySelector('mark')).toHaveTextContent(
      'it backs off exponentially',
    )
  })

  it('opens the first answer and closes the rest', async () => {
    open(aReport({ questions: QUESTIONS }))
    await panel('Question by question')
    expect(document.getElementById('turn-turn-2')?.closest('details')).toHaveAttribute('open')
    expect(document.getElementById('turn-turn-4')?.closest('details')).not.toHaveAttribute('open')
  })

  it('keeps a follow-up with its question, and shows a skipped one in short', async () => {
    open(aReport({ questions: QUESTIONS }))
    const questions = within(await panel('Question by question'))
    const [first, followup, second] = questions.getAllByRole('listitem').filter((item) =>
      item.querySelector('h3'),
    )
    expect(first).toContainElement(followup ?? null)
    expect(followup).toHaveTextContent('Follow-up')
    expect(first).not.toContainElement(second ?? null)
    expect(second).toHaveTextContent('2. Tests Debugging and testingSkippedHow do you test it?')
    expect(second?.querySelector('details')).toBeNull()
  })

  it.each([
    ['Why does it try again?', 'In simpler words'],
    [aQuestionReview().question, 'The same question again'],
  ])('shows what the candidate asked back, and the reply (%s)', async (next, title) => {
    open(
      aReport({
        questions: [
          aQuestionReview({
            turn_id: 'turn-0',
            answer_turn_id: 'turn-0b',
            answer: 'Which worker?',
            outcome: 'clarified',
            level: null,
          }),
          aQuestionReview({ followup: true, question: next, remark: 'The one for e-mails.' }),
        ],
      }),
    )
    const questions = await panel('Question by question')
    expect(questions).toHaveTextContent('Asked back')
    expect(questions).toHaveTextContent('CandidateWhich worker?InterviewerThe one for e-mails.')
    expect(within(questions).getByRole('heading', { name: title })).toBeInTheDocument()
    expect(questions).not.toHaveTextContent('Follow-up')
  })

  it('says when the time for a question ran out', async () => {
    const comment = 'The time for this question ran out.'
    open(aReport({ questions: [aQuestionReview({ answer: '', outcome: 'skipped', level: null, comment })] }))
    expect(await panel('Question by question')).toHaveTextContent(comment)
  })

  it('lands on the answer a link in the address points to', async () => {
    open(aReport({ questions: QUESTIONS }), 'reviewer', {}, '#turn-turn-4')
    await panel('Question by question')
    await waitFor(() => expect(document.getElementById('turn-turn-4')).toHaveFocus())
    expect(document.getElementById('turn-turn-4')?.closest('details')).toHaveAttribute('open')
  })

  it('marks spoken answers, with the confidence when it is known', async () => {
    const said = (id: string, answer: string, stt_confidence: number | null, spoken = true) =>
      aQuestionReview({ turn_id: `q-${id}`, answer_turn_id: id, answer, spoken, stt_confidence })
    open(
      aReport({
        scores: [],
        questions: [said('a', 'Typed', null, false), said('b', 'Said', null), said('c', 'Mumbled', 0.42)],
      }),
    )
    await panel('Question by question')
    expect(answerIn('Typed').parentElement).toHaveTextContent(/^AnswerTyped$/)
    expect(answerIn('Said').parentElement).toHaveTextContent(
      'written down from speech',
    )
    expect(answerIn('Said').parentElement).not.toHaveTextContent('confidence')
    expect(answerIn('Mumbled').parentElement).toHaveTextContent('(transcription confidence 42%)')
  })
})

describe('report', () => {
  it('leaves out what a candidate does not receive, instead of showing it empty', async () => {
    open(asCandidateSees(aReport({ decision: 'hold' })), 'candidate')
    await area('Code understanding')
    const main = screen.getByRole('main')
    expect(main).not.toHaveTextContent(/null|undefined|AI recommendation|How this report was made/)
    for (const name of ['Decision', 'Ask next', 'Prepare for these questions', 'Repository signals']) {
      expect(screen.queryByRole('region', { name })).not.toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: /your own score/ })).not.toBeInTheDocument()
  })

  it('offers no review controls on a report the reader may not review', async () => {
    open(asCandidateSees(aReport()), 'admin')
    await area('Code understanding')
    expect(screen.queryByRole('button', { name: 'Record decision' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Give your own score/ })).not.toBeInTheDocument()
  })

  it('shows candidates everything in their own practice report', async () => {
    open(aReport({ mode: 'practice', can_review: false }), 'candidate')
    expect(await screen.findByText('Mixed')).toBeInTheDocument()
    expect(await panel('Repository signals')).toBeInTheDocument()
    expect(await panel('Prepare for these questions')).toHaveTextContent('How would you test the backoff?')
    expect(screen.queryByRole('radio')).not.toBeInTheDocument()
  })

  it('looks whole when it is from before the details were stored', async () => {
    const old = aReport({
      headline: null,
      strengths: [],
      improvements: [],
      not_assessed: [],
      next_questions: [],
      questions: [
        aQuestionReview({
          focus: null,
          level: null,
          covered_points: [],
          missing_points: [],
          comment: null,
        }),
      ],
    })
    open(old)
    expect(await panel('Result')).toHaveTextContent('Knows the retry logic well.')
    expect(await area('Code understanding')).toHaveTextContent('3 of 4')
    expect(document.getElementById('turn-turn-2')).toHaveTextContent('Because the API is flaky')
    for (const name of ['Strengths', 'What to improve', 'Ask next', 'Not scored', 'Covered']) {
      expect(screen.queryByRole('heading', { name })).not.toBeInTheDocument()
    }
    expect(screen.getByRole('main')).not.toHaveTextContent(/null|undefined/)
  })

  it('keeps signals apart from the scores and says they do not count', async () => {
    open(aReport())
    const signals = await panel('Repository signals')
    expect(signals).toHaveTextContent('One large first commit')
    expect(signals).toHaveTextContent('never affect a score')
    expect(await panel('Scores in detail')).not.toHaveTextContent('One large first commit')
  })

  it('tells reviewers, and only them, that the emails are not checked', async () => {
    const { unmount } = open(aReport())
    expect(await screen.findByText(/nobody has checked that they own them/)).toBeInTheDocument()
    unmount()
    open(aReport({ can_review: false, mode: 'practice' }), 'candidate')
    await panel('Repository signals')
    expect(screen.queryByText(/nobody has checked/)).not.toBeInTheDocument()
  })

  it('names the models and prompt versions, closed until asked for', async () => {
    open(aReport())
    const made = (await screen.findByText('How this report was made')).closest('details')
    expect(made).not.toHaveAttribute('open')
    expect(made).toHaveTextContent('gemini-test')
    expect(made).toHaveTextContent('rubric_scoreversion 2')
  })

  it('prints with everything open, and closes it again', async () => {
    const print = vi.fn(() => {
      window.dispatchEvent(new Event('beforeprint'))
      expect(document.querySelectorAll('main details:not([open])')).toHaveLength(0)
      window.dispatchEvent(new Event('afterprint'))
    })
    vi.stubGlobal('print', print)
    const { user } = open(aReport({ questions: QUESTIONS }))
    await user.click(await screen.findByRole('button', { name: 'Print or save as PDF' }))
    expect(print).toHaveBeenCalledOnce()
    expect(document.getElementById('turn-turn-2')?.closest('details')).toHaveAttribute('open')
    expect(document.getElementById('turn-turn-4')?.closest('details')).not.toHaveAttribute('open')
  })

  it('explains a report that is not ready, and looks again when asked', async () => {
    let ready = false
    const { user } = open(aReport(), 'candidate', {
      [REPORT]: () =>
        ready ? asCandidateSees(aReport()) : failure(404, 'The report is not ready yet'),
    })
    expect(await screen.findByText('There is no report here yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Go to the interview' })).toBeInTheDocument()
    ready = true
    await user.click(screen.getByRole('button', { name: 'Check again' }))
    expect(await area('Code understanding')).toBeInTheDocument()
  })

  it('offers a retry when loading fails', async () => {
    open(aReport(), 'reviewer', { [REPORT]: failure(403, 'Not allowed for your role') })
    expect(await screen.findByRole('alert')).toHaveTextContent('Not allowed for your role')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })
})

describe('reviewing', () => {
  it('needs a reason for an override, and shows both scores afterwards', async () => {
    const human = { score: 2, rationale: 'Missed the jitter.', grader_email: 'reviewer@example.com' }
    const overridden = aScore({ human })
    const route = 'PATCH /reports/report-1/scores/score-1'
    let saved = false
    const { user, calls } = open(aReport(), 'reviewer', {
      [REPORT]: () => (saved ? aReport({ overall: 2, scores: [overridden] }) : aReport()),
      [route]: () => {
        saved = true
        return overridden
      },
    })
    const score = within(await area('Code understanding'))

    await user.click(score.getByRole('button', { name: /Give your own score/ }))
    await user.click(score.getByRole('radio', { name: '2 Partly shown' }))
    await user.click(score.getByRole('button', { name: 'Save score' }))
    expect(score.getByRole('alert')).toHaveTextContent('Give a reason for your score.')
    expect(callsTo(calls, route)).toHaveLength(0)

    await user.type(score.getByLabelText('Reason (required)'), 'Missed the jitter.')
    await user.click(score.getByRole('button', { name: 'Save score' }))

    expect(await score.findByText('Reviewer’s score')).toBeInTheDocument()
    expect(callsTo(calls, route)[0]?.body).toEqual({ score: 2, rationale: 'Missed the jitter.' })
    const article = await area('Code understanding')
    expect(article).toHaveTextContent('AI score3 of 4')
    expect(article).toHaveTextContent('Reviewer’s score2 of 4')
    expect(article).toHaveTextContent('reviewer@example.com')
    expect(score.getByRole('button', { name: /Change your score/ })).toHaveFocus()
    // The overall score is the server's to work out
    await waitFor(async () => expect(await panel('Result')).toHaveTextContent('2 of 4Partly shown'))
  })

  it('forgets what was typed when an override is cancelled', async () => {
    const { user } = open(aReport())
    const score = within(await area('Code understanding'))
    await user.click(score.getByRole('button', { name: /Give your own score/ }))
    expect(score.getByRole('radio', { name: '1 Little shown' })).toHaveFocus()
    await user.type(score.getByLabelText('Reason (required)'), 'Wrong area')
    await user.click(score.getByRole('button', { name: 'Cancel' }))
    await user.click(score.getByRole('button', { name: /Give your own score/ }))
    expect(score.getByLabelText('Reason (required)')).toHaveValue('')
  })

  it('suggests what to ask next', async () => {
    open(aReport())
    expect(await panel('Ask next')).toHaveTextContent('How would you test the backoff?')
  })

  it('suggests no decision, and records the one the reviewer makes', async () => {
    const route = 'PATCH /reports/report-1/decision'
    const { user, calls } = open(aReport({ recommendation: 'weak' }), 'reviewer', {
      [route]: aReport({ decision: 'hold', decided_by: 'reviewer@example.com' }),
    })
    const decision = within(await panel('Decision'))
    for (const radio of decision.getAllByRole('radio')) expect(radio).not.toBeChecked()
    await user.click(decision.getByRole('button', { name: 'Record decision' }))
    expect(decision.getByRole('alert')).toHaveTextContent('Choose an outcome first.')
    expect(callsTo(calls, route)).toHaveLength(0)

    await user.click(decision.getByRole('radio', { name: 'Hold' }))
    await user.click(decision.getByRole('button', { name: 'Record decision' }))
    await waitFor(() => expect(callsTo(calls, route)[0]?.body).toEqual({ decision: 'hold' }))
    expect(await screen.findByText('On hold by reviewer@example.com')).toBeInTheDocument()
    expect(decision.getByRole('button', { name: 'Change decision' })).toHaveFocus()
  })
})

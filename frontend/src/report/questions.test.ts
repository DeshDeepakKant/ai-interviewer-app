import { describe, expect, it } from 'vitest'
import { aQuestionReview, aScore } from '../test/fixtures'
import { groupQuestions, markQuotes, quotesFrom, whyNoScore } from './questions'

describe('groupQuestions', () => {
  it('puts follow-ups with the question before them', () => {
    const [first, more, second] = [
      aQuestionReview({ turn_id: 'a' }),
      aQuestionReview({ turn_id: 'b', followup: true }),
      aQuestionReview({ turn_id: 'c', number: 2 }),
    ]
    expect(groupQuestions([first, more, second])).toEqual([
      { main: first, followups: [more] },
      { main: second, followups: [] },
    ])
  })
})

describe('markQuotes', () => {
  const marked = (text: string, quotes: string[]) =>
    markQuotes(text, quotes)
      .map(({ text, quoted }) => (quoted ? `[${text}]` : text))
      .join('')

  it('marks the quotes and keeps every other word', () => {
    expect(marked('It backs off, then it stops.', ['it stops', 'backs off'])).toBe(
      'It [backs off], then [it stops].',
    )
  })

  it('handles quotes that overlap, repeat or are not there', () => {
    expect(marked('one two three', ['one two', 'two three', 'two'])).toBe('[one two][ three]')
    expect(marked('one two three', ['four'])).toBe('one two three')
  })
})

it('takes only verified quotes of this answer', () => {
  const scores = [
    aScore({ quote: 'yes' }),
    aScore({ quote: 'made up', flagged: true }),
    aScore({ quote: 'elsewhere', turn_id: 'turn-9' }),
  ]
  expect(quotesFrom(scores, 'turn-2')).toEqual(['yes'])
})

it('says in a word why an area has no score', () => {
  const asked = (outcome: 'answered' | 'skipped' | 'unanswered') => [
    aQuestionReview({ focus: 'debugging_and_testing', outcome }),
  ]
  expect(whyNoScore('debugging_and_testing', asked('answered'))).toBe('Too little to score')
  expect(whyNoScore('debugging_and_testing', asked('skipped'))).toBe('Skipped')
  expect(whyNoScore('debugging_and_testing', asked('unanswered'))).toBe('Not answered')
  expect(whyNoScore('code_understanding', asked('answered'))).toBe('Not asked')
  expect(whyNoScore('code_understanding', [aQuestionReview({ focus: null })])).toBe('Not scored')
})

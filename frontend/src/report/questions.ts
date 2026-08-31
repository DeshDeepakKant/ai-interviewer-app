import type { Dimension, QuestionReview, Score } from '../api/types'

export interface QuestionGroup {
  main: QuestionReview
  followups: QuestionReview[]
}

/** The API lists every follow-up right after the question it belongs to. */
export function groupQuestions(questions: QuestionReview[]): QuestionGroup[] {
  const groups: QuestionGroup[] = []
  for (const question of questions) {
    const group = groups.at(-1)
    if (question.followup && group) group.followups.push(question)
    else groups.push({ main: question, followups: [] })
  }
  return groups
}

/** The question that got this answer. */
export const questionOf = (questions: QuestionReview[], answerTurnId: string) =>
  questions.find(({ answer_turn_id }) => answer_turn_id === answerTurnId)

/** Why an area has no score, in a word or two. The full reason comes from the report. */
export function whyNoScore(dimension: Dimension, questions: QuestionReview[]): string {
  // Older interviews did not record what a question was for
  if (questions.every(({ focus }) => focus === null)) return 'Not scored'
  const outcomes = questions
    .filter(({ focus }) => focus === dimension)
    .map(({ outcome }) => outcome)
  if (outcomes.length === 0) return 'Not asked'
  if (outcomes.includes('answered')) return 'Too little to score'
  return outcomes.includes('skipped') ? 'Skipped' : 'Not answered'
}

/** The words in this answer that a score rests on. */
export const quotesFrom = (scores: Score[], answerTurnId: string | null) =>
  scores
    .filter(({ turn_id, quote, flagged }) => turn_id === answerTurnId && quote && !flagged)
    .map(({ quote }) => quote)

export interface Piece {
  text: string
  quoted: boolean
}

/** Cuts a text at the quotes in it. A quote that is not there word for word is left out. */
export function markQuotes(text: string, quotes: string[]): Piece[] {
  const ranges = quotes
    .map((quote) => ({ start: text.indexOf(quote), length: quote.length }))
    .filter(({ start }) => start >= 0)
    .toSorted((a, b) => a.start - b.start)
  const pieces: Piece[] = []
  let done = 0
  for (const { start, length } of ranges) {
    const from = Math.max(start, done)
    const to = start + length
    if (to <= from) continue
    pieces.push({ text: text.slice(done, from), quoted: false })
    pieces.push({ text: text.slice(from, to), quoted: true })
    done = to
  }
  pieces.push({ text: text.slice(done), quoted: false })
  return pieces.filter((piece) => piece.text)
}

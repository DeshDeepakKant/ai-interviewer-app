import { Link } from 'react-router'
import type { QuestionReview } from '../api/types'
import { linkClass } from '../components/Button'
import { questionOf } from './questions'

/** From a claim about an answer to the answer itself. Nothing when it is not in the report. */
export function AnswerLink({
  turnId,
  questions,
}: {
  turnId: string | null
  questions: QuestionReview[]
}) {
  const question = turnId ? questionOf(questions, turnId) : undefined
  if (!question) return null
  return (
    <Link to={`#turn-${turnId}`} className={`text-sm ${linkClass}`}>
      Find the answer in question {question.number}
    </Link>
  )
}

import type { Finding, QuestionReview, Report } from '../api/types'
import { Section } from '../components/Section'
import { TextWithCode } from '../components/TextWithCode'
import { AnswerLink } from './AnswerLink'

/** What went well beside what did not. Reports from before these were written have neither. */
export function Findings({ report }: { report: Report }) {
  const { strengths, improvements, questions } = report
  if (strengths.length + improvements.length === 0) return null
  return (
    <div className="@container">
      <div className="grid gap-6 @xl:auto-cols-fr @xl:grid-flow-col">
        <FindingList title="Strengths" findings={strengths} questions={questions} />
        <FindingList title="What to improve" findings={improvements} questions={questions} />
      </div>
    </div>
  )
}

function FindingList({
  title,
  findings,
  questions,
}: {
  title: string
  findings: Finding[]
  questions: QuestionReview[]
}) {
  if (findings.length === 0) return null
  return (
    <Section title={title}>
      <ul className="divide-y divide-rule">
        {findings.map(({ text, turn_id }, index) => (
          <li key={index} className="py-3 first:pt-0 last:pb-0">
            <p className="max-w-prose">
              <TextWithCode text={text} />
            </p>
            <AnswerLink turnId={turn_id} questions={questions} />
          </li>
        ))}
      </ul>
    </Section>
  )
}

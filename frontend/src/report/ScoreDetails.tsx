import type { QuestionReview, Report, Score } from '../api/types'
import { CodeRefText } from '../components/CodeRef'
import { Notice } from '../components/Feedback'
import { ScoreMeter, ScoreText } from '../components/ScoreMeter'
import { Section } from '../components/Section'
import { TextWithCode } from '../components/TextWithCode'
import { formatPercent } from '../lib/format'
import { scoreWord } from '../lib/score'
import { AnswerLink } from './AnswerLink'
import { OverrideForm } from './OverrideForm'
import { DIMENSIONS, dimensionTitle } from './rubric'

export function ScoreDetails({ report }: { report: Report }) {
  const { scores, not_assessed: missing } = report
  // With no answers there is one reason for all of it, and the result above has given it
  if (scores.length === 0 && report.questions_answered === 0) return null
  return (
    <Section
      title="Scores in detail"
      note={
        report.stt_used &&
        'Some answers were transcribed from speech, so wording may be slightly off. Fluency and accent are not scored.'
      }
      className="print:break-inside-auto!"
    >
      <div className="@container divide-y divide-rule">
        {DIMENSIONS.map((dimension) => {
          const score = scores.find((candidate) => candidate.dimension === dimension.key)
          return (
            score && (
              <Area key={dimension.key} dimension={dimension} score={score} report={report} />
            )
          )
        })}
        {missing.length > 0 && (
          <div className="py-6 first:pt-0 last:pb-0">
            <h3>Not scored</h3>
            <dl className="mt-3 grid gap-x-8 gap-y-1 @xl:grid-cols-[13rem_minmax(0,1fr)] @xl:gap-y-2">
              {missing.map(({ dimension, reason }) => (
                <div key={dimension} className="contents">
                  <dt className="mt-2 first:mt-0 @xl:mt-0">{dimensionTitle(dimension)}</dt>
                  <dd className="text-muted">
                    <TextWithCode text={reason} />
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </div>
    </Section>
  )
}

/** The score on the left, what it rests on beside it. */
function Area({
  dimension: { key, title, asks },
  score,
  report,
}: {
  dimension: (typeof DIMENSIONS)[number]
  score: Score
  report: Report
}) {
  const id = `score-${key}`
  const { human } = score
  return (
    <article
      aria-labelledby={id}
      className="grid gap-x-8 gap-y-4 py-6 print:break-inside-avoid first:pt-0 last:pb-0 @xl:grid-cols-[13rem_minmax(0,1fr)]"
    >
      <div>
        <h3 id={id} tabIndex={-1} className="scroll-mt-6 focus:outline-none">
          {title}
        </h3>
        <p className="text-sm text-muted">{asks}</p>
        <div className="mt-3 flex max-w-xs flex-wrap gap-x-8 gap-y-3 @xl:block @xl:space-y-3">
          <Verdict name={human ? 'AI score' : undefined} value={score.score}>
            {`Confidence ${formatPercent(score.confidence)}`}
          </Verdict>
          {human && (
            <div className="text-pen">
              <Verdict name="Reviewer’s score" value={human.score} person>
                {human.grader_email}
              </Verdict>
            </div>
          )}
        </div>
      </div>

      <div className="min-w-0 space-y-4">
        <p className="max-w-prose">
          <TextWithCode text={score.rationale} />
        </p>
        <Evidence score={score} questions={report.questions} />
        {score.flagged && (
          <Notice tone="caution">
            <p className="font-[600]">Evidence not verified</p>
            <p className="text-sm">
              The quote or the code reference could not be matched to the answers or the repository.
              Check it before you rely on this score.
            </p>
          </Notice>
        )}
        {human && (
          <div className="answer">
            <p className="text-sm font-[550] text-pen">Reviewer’s reason</p>
            <p className="whitespace-pre-wrap">{human.rationale}</p>
          </div>
        )}
        {report.can_review && (
          <OverrideForm
            score={score}
            title={title}
            reportId={report.id}
            interviewId={report.interview_id}
          />
        )}
      </div>
    </article>
  )
}

function Verdict({
  name,
  value,
  person = false,
  children,
}: {
  name: string | undefined
  value: number
  person?: boolean
  children: string
}) {
  return (
    <div>
      {name && <p className="text-sm">{name}</p>}
      <p className="flex items-baseline gap-2">
        <ScoreText value={value} className="text-lg" />
        <span className="font-[550]">{scoreWord(value)}</span>
      </p>
      <ScoreMeter value={value} tone={person ? 'person' : 'plain'} className="mt-1 w-40" />
      <p className={`mt-1.5 text-sm ${person ? '' : 'text-muted'}`}>{children}</p>
    </div>
  )
}

/** Selected lines are evidence that was found, so this must not look like them if it was not. */
function Evidence({ score, questions }: { score: Score; questions: QuestionReview[] }) {
  return (
    <figure
      className={`-mr-(--pad) py-3 pr-(--pad) pl-4 ${score.flagged ? 'unverified' : 'selected'}`}
    >
      {score.quote ? (
        <blockquote className="max-w-prose font-[550] whitespace-pre-wrap">“{score.quote}”</blockquote>
      ) : (
        <p>No quote was given.</p>
      )}
      <figcaption className="mt-2 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        {score.code_ref && <CodeRefText text={score.code_ref} />}
        {score.quote && <AnswerLink turnId={score.turn_id} questions={questions} />}
      </figcaption>
    </figure>
  )
}

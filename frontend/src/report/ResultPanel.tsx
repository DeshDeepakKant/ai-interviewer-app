import { Link } from 'react-router'
import type { Report } from '../api/types'
import { Chip } from '../components/Chip'
import { ScoreMeter, ScoreText } from '../components/ScoreMeter'
import { Section } from '../components/Section'
import { TextWithCode } from '../components/TextWithCode'
import { count } from '../lib/format'
import { formatScore, MAX_SCORE, scoreWord } from '../lib/score'
import { whyNoScore } from './questions'
import { DIMENSIONS, RECOMMENDATION_LABELS } from './rubric'

/** The whole result at a glance. Everything below it is the detail. */
export function ResultPanel({ report }: { report: Report }) {
  const { overall, headline, summary, recommendation } = report
  const reviewed = report.scores.filter(({ human }) => human).length
  return (
    <Section title="Result">
      <div className="@container">
        <div
          className={`grid gap-x-12 gap-y-7 ${overall === null ? '' : '@xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]'}`}
        >
          <div>
            {overall === null ? (
              <p className="text-lg font-[620]">No score</p>
            ) : (
              <>
                <p className="flex flex-wrap items-baseline gap-x-4">
                  <span className="tabular-nums">
                    <span className="text-4xl leading-none font-[620]">{formatScore(overall)}</span>
                    <span className="text-lg text-muted"> of {MAX_SCORE}</span>
                  </span>
                  <span className="text-lg font-[620]">{scoreWord(overall)}</span>
                </p>
                <p className="mt-1.5 text-sm text-muted">{basis(report)}</p>
                {reviewed > 0 && (
                  <p className="mt-1.5 text-sm text-pen">
                    Counts the reviewer’s {reviewed === 1 ? 'score' : 'scores'} in place of the AI’s
                  </p>
                )}
              </>
            )}
            {headline && (
              <p className="mt-4 max-w-prose text-[1.0625rem] leading-snug font-[600]">
                <TextWithCode text={headline} />
              </p>
            )}
            <p className="mt-2 max-w-prose whitespace-pre-wrap">
              <TextWithCode text={summary} />
            </p>
            {overall === null && (
              <p className="mt-2 max-w-prose">
                {report.can_review
                  ? 'This says nothing about the candidate’s skills. Ask them to take another interview, or talk to them.'
                  : 'Next time, answer even when you are unsure. A weak answer can be scored, a skipped question cannot.'}
              </p>
            )}
            {recommendation && (
              <p className="mt-4 flex flex-wrap items-center gap-x-2.5 gap-y-1">
                AI recommendation <Chip>{RECOMMENDATION_LABELS[recommendation]}</Chip>
              </p>
            )}
          </div>
          {overall !== null && <ScoreChart report={report} />}
        </div>
        <p className="mt-6 border-t border-rule pt-3 text-sm text-muted">
          An AI wrote this report and it can be wrong.
          {report.mode === 'interview' && ' A person makes the decision.'}
        </p>
      </div>
    </Section>
  )
}

/** What the average rests on: one good answer among skipped ones must not look like a full result. */
function basis({ scores, questions }: Report): string {
  const areas =
    scores.length === DIMENSIONS.length
      ? `The average of all ${DIMENSIONS.length} areas`
      : `The average of ${count(scores.length, 'area')}. ${DIMENSIONS.length - scores.length} of ${DIMENSIONS.length} could not be scored`
  const skipped = questions.filter(({ outcome }) => outcome === 'skipped').length
  return skipped > 0 ? `${areas}. ${count(skipped, 'question')} skipped` : areas
}

/** Every area as a bar, each linked to the evidence for it further down. */
function ScoreChart({ report: { scores, questions } }: { report: Report }) {
  return (
    <ul aria-label="Scores by area" className="space-y-3.5">
      {DIMENSIONS.map(({ key, title }) => {
        const score = scores.find(({ dimension }) => dimension === key)
        if (!score) {
          return (
            <li key={key} className="flex items-baseline justify-between gap-4 text-muted">
              <span>{title}</span>
              <span className="shrink-0 text-sm">{whyNoScore(key, questions)}</span>
            </li>
          )
        }
        return (
          <li key={key}>
            <Link to={`#score-${key}`} className="group block rounded-chip">
              <span className="flex items-baseline justify-between gap-4">
                <span className="group-hover:underline">{title}</span>
                <ScoreText value={score.score} />
              </span>
              <ScoreMeter value={score.score} className="mt-1.5" />
              {score.human && (
                <>
                  <span className="mt-1.5 flex items-baseline justify-between gap-4 text-sm text-pen">
                    <span>Reviewer</span>
                    <ScoreText value={score.human.score} />
                  </span>
                  <ScoreMeter value={score.human.score} tone="person" className="mt-1" />
                </>
              )}
              {score.flagged && (
                <span className="mt-1 block text-sm text-caution">Evidence not verified</span>
              )}
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

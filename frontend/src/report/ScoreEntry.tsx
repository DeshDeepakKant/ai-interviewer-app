import type { Score } from '../api/types'
import { linkClass } from '../components/Button'
import { CodeRefText } from '../components/CodeRef'
import { Notice } from '../components/Feedback'
import { Steps } from '../components/Steps'
import { formatPercent } from '../lib/format'
import { OverrideForm } from './OverrideForm'
import { MAX_SCORE, type DIMENSIONS } from './rubric'

interface ScoreEntryProps {
  dimension: (typeof DIMENSIONS)[number]
  score: Score | undefined
  /** Set for reviewers, who can put their own score beside the AI's. */
  override?: { reportId: string; interviewId: string }
}

export function ScoreEntry({ dimension, score, override }: ScoreEntryProps) {
  const id = `score-${dimension.key}`
  return (
    <li className="py-8 first:pt-2 last:pb-0">
      <article aria-labelledby={id}>
        <h3 id={id} className="scroll-mt-6 text-xl leading-snug">
          {dimension.title}
        </h3>
        <p className="text-sm text-muted">{dimension.asks}</p>
        {score ? (
          <Assessed score={score} title={dimension.title} override={override} />
        ) : (
          <p className="mt-3 text-muted">Not assessed in this interview</p>
        )}
      </article>
    </li>
  )
}

/** The verdict on the left, what it rests on beside it. */
function Assessed({
  score,
  title,
  override,
}: {
  score: Score
  title: string
  override: ScoreEntryProps['override']
}) {
  const { human } = score
  return (
    <div className="mt-4 space-y-4">
      <div className="grid gap-x-8 gap-y-5 md:grid-cols-2">
        <div className="space-y-4">
          <div className="flex flex-wrap gap-x-10 gap-y-4">
            <div>
              <p className="text-sm text-muted">AI score</p>
              <ScoreScale value={score.score} />
              <p className="mt-1.5 text-sm text-muted">
                Confidence {formatPercent(score.confidence)}
              </p>
            </div>
            {human && (
              <div className="text-pen">
                <p className="text-sm">Reviewer’s score</p>
                <ScoreScale value={human.score} />
                <p className="mt-1.5 text-sm">{human.grader_email}</p>
              </div>
            )}
          </div>
          <p className="max-w-prose">{score.rationale}</p>
        </div>

        {/* Selected lines are evidence that was found, so this must not look like them if it was not */}
        <figure
          className={`-mx-(--pad) self-start px-(--pad) py-4 md:ml-0 md:pl-5 ${score.flagged ? 'unverified' : 'selected'}`}
        >
          {score.quote ? (
            <blockquote className="text-lg leading-snug font-[550] whitespace-pre-wrap">
              “{score.quote}”
            </blockquote>
          ) : (
            <p>No quote was given.</p>
          )}
          <figcaption className="mt-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            {score.code_ref && <CodeRefText text={score.code_ref} />}
            {score.quote && score.turn_id && (
              <a href={`#turn-${score.turn_id}`} className={`text-sm ${linkClass}`}>
                Find in transcript
              </a>
            )}
          </figcaption>
        </figure>
      </div>

      {score.flagged && (
        <Notice tone="caution">
          <p className="font-[600]">Evidence not verified</p>
          <p className="text-sm">
            The quote or the code reference above could not be matched to the transcript or the
            repository. Do not rely on this score without checking it.
          </p>
        </Notice>
      )}
      {human && <p className="answer whitespace-pre-wrap">{human.rationale}</p>}
      {override && <OverrideForm key={human?.score} score={score} title={title} {...override} />}
    </div>
  )
}

function ScoreScale({ value }: { value: number }) {
  return (
    <div className="flex items-center gap-3">
      <p className="text-3xl leading-tight font-[600] tabular-nums">
        {value} <span className="text-base font-[450]">of {MAX_SCORE}</span>
      </p>
      <Steps value={value} max={MAX_SCORE} className="w-20" />
    </div>
  )
}

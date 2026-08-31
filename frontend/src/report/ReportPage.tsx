import { useQuery } from '@tanstack/react-query'
import { Link, useOutletContext, useParams } from 'react-router'
import { ApiError } from '../api/errors'
import { interviewQuery, reportQuery } from '../api/queries'
import type { InterviewDetail, Report, Score, User } from '../api/types'
import { isReviewer } from '../auth/useSession'
import { buttonClass } from '../components/Button'
import { CodeRefList } from '../components/CodeRef'
import { LoadError, Loading, Notice } from '../components/Feedback'
import { PageHeader, Section } from '../components/Section'
import { SignalList } from '../components/Signals'
import { Steps } from '../components/Steps'
import { formatDateTime, formatPercent, MODE_LABELS } from '../lib/format'
import { DecisionForm } from './DecisionForm'
import { decisionLabel, DIMENSIONS, MAX_SCORE, RECOMMENDATION_LABELS } from './rubric'
import { ScoreEntry } from './ScoreEntry'

export function ReportPage() {
  const { interviewId = '' } = useParams()
  const user = useOutletContext<User>()
  const report = useQuery(reportQuery(interviewId))
  const interview = useQuery(interviewQuery(interviewId))

  if (report.isPending) return <Loading>Loading the report</Loading>
  if (!report.data) {
    const missing = report.error instanceof ApiError && [404, 409].includes(report.error.status)
    return (
      <PageHeader title={missing ? 'There is no report here yet' : 'The report could not be loaded'}>
        <LoadError error={report.error} onRetry={() => void report.refetch()} />
        {missing && !isReviewer(user) && (
          <Link to={`/interviews/${interviewId}`} className={`mt-4 ${buttonClass()}`}>
            Go to the interview
          </Link>
        )}
      </PageHeader>
    )
  }
  return (
    <ReportView
      report={report.data}
      interview={interview.data}
      reviewer={report.data.can_review}
    />
  )
}

function ReportView({
  report,
  interview,
  reviewer,
}: {
  report: Report
  interview: InterviewDetail | undefined
  reviewer: boolean
}) {
  const { recommendation, signals, candidate_email: candidate } = report
  return (
    <div className={reviewer ? '' : 'mx-auto max-w-4xl'}>
      <PageHeader
        title={interview ? interview.project_names.join(', ') : 'Interview report'}
        documentTitle="Report"
      >
        {interview && (
          <p className="mt-2 text-muted">
            {MODE_LABELS[report.mode]} report, {formatDateTime(interview.created_at)}
          </p>
        )}
        {candidate && <p className="mt-1 text-lg font-[550]">{candidate}</p>}
      </PageHeader>

      {/* On wide screens the decision stays in view beside the evidence for it */}
      <div
        className={`grid gap-6 ${reviewer ? 'lg:grid-cols-[minmax(0,1fr)_19rem] lg:grid-rows-[auto_1fr]' : ''}`}
      >
        <Section title="Summary">
          <Notice>
            <p className="font-[600]">AI recommendation. A human makes the decision.</p>
            <p className="text-sm text-muted">
              The scores and text below were written by an AI from the interview transcript. They
              can be wrong. No one is rejected automatically.
            </p>
          </Notice>
          <div className="mt-6 grid gap-x-10 gap-y-6 md:grid-cols-[minmax(0,1fr)_17rem]">
            <div>
              {recommendation && (
                <p className="mb-3 text-lg">
                  The AI’s recommendation:{' '}
                  <strong className="font-[650]">{RECOMMENDATION_LABELS[recommendation]}</strong>
                </p>
              )}
              <p className="max-w-prose whitespace-pre-wrap">{report.summary}</p>
            </div>
            <ScoreOverview scores={report.scores} />
          </div>
        </Section>

        {reviewer && (
          <Section
            on="act"
            title="Decision"
            note="Set by a reviewer, never by the AI."
            className="self-start lg:sticky lg:top-6 lg:row-span-2"
          >
            <DecisionForm key={report.decision} report={report} />
          </Section>
        )}
        {!reviewer && report.decision && (
          <Section title="Decision" note="Made by a person.">
            <p className="text-lg font-[550] text-pen">{decisionLabel(report.decision)}</p>
          </Section>
        )}

        <div className="min-w-0 space-y-6 lg:col-start-1">
          <Section
            title="Scores"
            note={
              <>
                From 1 to 4, each with the candidate’s own words and the code they were about.
                {report.stt_used &&
                  ' Some answers were transcribed from speech, so wording may be slightly off. Fluency and accent are not scored.'}
              </>
            }
          >
            <ol className="divide-y divide-rule">
              {DIMENSIONS.map((dimension) => (
                <ScoreEntry
                  key={dimension.key}
                  dimension={dimension}
                  score={report.scores.find((score) => score.dimension === dimension.key)}
                  override={
                    reviewer ? { reportId: report.id, interviewId: report.interview_id } : undefined
                  }
                />
              ))}
            </ol>
          </Section>

          {interview && interview.turns.length > 0 && (
            <Section title="Transcript">
              <Transcript interview={interview} />
            </Section>
          )}

          {signals && (
            <Section
              title="Signals, not scores"
              note={
                <>
                  Observations about the repository and its history. They helped choose what to ask.
                  They did not affect any score above.
                  {reviewer &&
                    ' The account and commit emails are what the candidate entered: nobody has checked that they own them.'}
                </>
              }
            >
              {signals.length > 0 ? (
                <SignalList signals={signals} />
              ) : (
                <p className="text-muted">Nothing was noted.</p>
              )}
            </Section>
          )}

          {(report.models ?? report.prompt_versions) && (
            <Section
              on="ground"
              title="How this was made"
              note="The models and prompt versions behind this report."
              className="pt-4"
            >
              <dl className="grid max-w-prose gap-x-6 gap-y-1 text-sm sm:grid-cols-[max-content_1fr]">
                {Object.entries(report.models ?? {}).map(([role, model]) => (
                  <ProvenanceRow key={role} name={`Model, ${role}`} value={model} />
                ))}
                {Object.entries(report.prompt_versions ?? {}).map(([prompt, version]) => (
                  <ProvenanceRow key={prompt} name={`Prompt, ${prompt}`} value={`v${version}`} />
                ))}
              </dl>
            </Section>
          )}
        </div>
      </div>
    </div>
  )
}

/** Every score at once, each linked to the evidence for it further down. */
function ScoreOverview({ scores }: { scores: Score[] }) {
  return (
    <ul aria-label="Scores at a glance" className="space-y-1 self-start text-sm">
      {DIMENSIONS.map(({ key, title }) => {
        const score = scores.find(({ dimension }) => dimension === key)
        return (
          <li key={key}>
            <a href={`#score-${key}`} className="group block rounded-chip py-1.5">
              <span className="flex items-baseline justify-between gap-4">
                <span className="font-[550] group-hover:underline">{title}</span>
                <span className={score ? 'shrink-0 tabular-nums' : 'shrink-0 text-muted'}>
                  {score ? `${score.score} of ${MAX_SCORE}` : 'Not assessed'}
                </span>
              </span>
              <Steps value={score?.score ?? 0} max={MAX_SCORE} className="mt-1" />
              {score?.human && (
                <span className="mt-1.5 block text-pen">
                  <span className="flex justify-between gap-4">
                    <span>Reviewer</span>
                    <span className="tabular-nums">
                      {score.human.score} of {MAX_SCORE}
                    </span>
                  </span>
                  <Steps value={score.human.score} max={MAX_SCORE} className="mt-1" />
                </span>
              )}
              {score?.flagged && (
                <span className="mt-1 block text-caution">Check the evidence for this one</span>
              )}
            </a>
          </li>
        )
      })}
    </ul>
  )
}

function ProvenanceRow({ name, value }: { name: string; value: string }) {
  return (
    <>
      <dt className="text-muted">{name}</dt>
      <dd className="mb-2 font-[550] sm:mb-0">{value}</dd>
    </>
  )
}

/** The speech service may not say how sure it was; the answer was checked by the candidate anyway. */
function spokenNote(confidence: number | null): string {
  const said = 'spoken and transcribed, then checked by the candidate'
  return confidence === null ? said : `${said} (transcription confidence ${formatPercent(confidence)})`
}

function Transcript({ interview }: { interview: InterviewDetail }) {
  return (
    <ol className="space-y-5">
      {interview.turns.map((turn) => (
        <li
          key={turn.id}
          id={`turn-${turn.id}`}
          tabIndex={-1}
          className="turn scroll-mt-6"
        >
          {turn.role === 'interviewer' ? (
            <div className="space-y-3 pt-3">
              <p className="max-w-prose text-lg leading-snug font-[550]">{turn.text}</p>
              <CodeRefList label="Code cited" values={turn.citations} />
            </div>
          ) : (
            <div className="answer">
              <p className="text-sm font-[550] text-pen">
                Answer{turn.spoken && `, ${spokenNote(turn.stt_confidence)}`}
              </p>
              <p className="whitespace-pre-wrap">{turn.text}</p>
            </div>
          )}
        </li>
      ))}
    </ol>
  )
}

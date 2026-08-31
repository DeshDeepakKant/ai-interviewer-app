import { useQuery } from '@tanstack/react-query'
import { ChevronDown, FileClock, Printer } from 'lucide-react'
import { Link, useOutletContext, useParams } from 'react-router'
import { ApiError } from '../api/errors'
import { reportQuery } from '../api/queries'
import type { Report, User } from '../api/types'
import { isCandidate } from '../auth/useSession'
import { Button, buttonClass } from '../components/Button'
import { EmptyState } from '../components/EmptyState'
import { LoadError, Loading } from '../components/Feedback'
import { PageHeader, Section } from '../components/Section'
import { SignalList } from '../components/Signals'
import { TextWithCode } from '../components/TextWithCode'
import { formatDateTime, formatDuration, MODE_LABELS } from '../lib/format'
import { DecisionForm } from './DecisionForm'
import { Findings } from './Findings'
import { QuestionList } from './QuestionList'
import { ResultPanel } from './ResultPanel'
import { ScoreDetails } from './ScoreDetails'
import { useHashTarget, useOpenWhilePrinting } from './useReportDocument'

export function ReportPage() {
  const { interviewId = '' } = useParams()
  const user = useOutletContext<User>()
  const report = useQuery(reportQuery(interviewId))
  // An admin can be either: the candidate of their own interview, the reviewer of others
  const own = isCandidate(user) && !report.data?.can_review

  if (report.data) return <ReportView report={report.data} own={own} />
  const missing = report.error instanceof ApiError && [404, 409].includes(report.error.status)
  return (
    <>
      <PageHeader title="Report" back={backTo(own)} />
      {report.isPending && <Loading>Loading the report</Loading>}
      {missing && (
        <div className="sheet">
          <EmptyState
            icon={FileClock}
            title="There is no report here yet"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                {isCandidate(user) && (
                  <Link to={`/interviews/${interviewId}`} className={buttonClass('primary')}>
                    Go to the interview
                  </Link>
                )}
                <Button busy={report.isFetching} onClick={() => void report.refetch()}>
                  Check again
                </Button>
              </div>
            }
          >
            It appears once the interview has ended and its answers have been scored.
          </EmptyState>
        </div>
      )}
      {report.error && !missing && (
        <LoadError error={report.error} onRetry={() => void report.refetch()} />
      )}
    </>
  )
}

const backTo = (own: boolean) =>
  own ? { to: '/interviews', label: 'Interviews' } : { to: '/review', label: 'Reviews' }

function ReportView({ report, own }: { report: Report; own: boolean }) {
  const hash = useHashTarget()
  useOpenWhilePrinting()
  const { can_review: reviewing, next_questions, signals } = report
  const projects = report.project_names.join(', ')
  const askNext = next_questions && next_questions.length > 0 && (
    <AskNext questions={next_questions} reviewing={reviewing} />
  )
  return (
    // Browsers leave out backgrounds on paper, and with them the bars and the marked words
    <div className="[print-color-adjust:exact]">
      <PageHeader
        title={projects}
        documentTitle={`Report, ${projects}`}
        back={backTo(own)}
        actions={
          <>
            <Button onClick={() => window.print()}>
              <Printer aria-hidden="true" className="size-4" />
              Print or save as PDF
            </Button>
            {own && (
              <Link to="/interviews/new" className={buttonClass('primary')}>
                Practise again
              </Link>
            )}
          </>
        }
      >
        {report.candidate_email && (
          <p className="font-[550] text-ink">{report.candidate_email}</p>
        )}
        <p>{sessionLine(report)}</p>
      </PageHeader>

      {/* On wide screens the decision stays in view beside the evidence for it */}
      <div
        className={`grid gap-6 ${reviewing ? 'xl:grid-cols-[minmax(0,1fr)_18rem] xl:grid-rows-[auto_1fr]' : ''}`}
      >
        <ResultPanel report={report} />

        {reviewing && (
          <div className="space-y-6 self-start xl:sticky xl:top-6 xl:row-span-2">
            <Section title="Decision" className={report.decision ? '' : 'no-print'}>
              <DecisionForm report={report} />
            </Section>
            {askNext}
          </div>
        )}

        <div className="min-w-0 space-y-6 xl:col-start-1">
          <Findings report={report} />
          <ScoreDetails report={report} />
          <QuestionList report={report} hash={hash} />
          {!reviewing && askNext}
          {signals && signals.length > 0 && (
            <Section
              title="Repository signals"
              note={`They helped choose what to ask and never affect a score.${
                reviewing
                  ? ' The account and commit emails are what the candidate entered: nobody has checked that they own them.'
                  : ''
              }`}
            >
              <SignalList signals={signals} />
            </Section>
          )}
          {(report.models ?? report.prompt_versions) && <Provenance report={report} />}
        </div>
      </div>
    </div>
  )
}

/** "Interview on 10 Jul 2026, 7:30 PM, 15 min long. 6 of 7 questions answered." */
function sessionLine(report: Report): string {
  const { mode, started_at, duration_s, questions_answered: answered, questions_asked: asked } = report
  const when = started_at ? ` on ${formatDateTime(started_at)}` : ''
  const long = duration_s > 0 ? `, ${formatDuration(duration_s)} long` : ''
  const answers = asked > 0 ? ` ${answered} of ${asked} questions answered.` : ''
  return `${MODE_LABELS[mode]}${when}${long}.${answers}`
}

function AskNext({ questions, reviewing }: { questions: string[]; reviewing: boolean }) {
  return (
    <Section title={reviewing ? 'Ask next' : 'Prepare for these questions'}>
      <ol className="list-decimal space-y-2.5 pl-5 marker:text-muted">
        {questions.map((question, index) => (
          <li key={index} className="max-w-prose pl-1">
            <TextWithCode text={question} />
          </li>
        ))}
      </ol>
    </Section>
  )
}

function Provenance({ report: { models, prompt_versions } }: { report: Report }) {
  const rows = [
    ...Object.entries(models ?? {}).map(([role, model]) => [`Model, ${role}`, model]),
    ...Object.entries(prompt_versions ?? {}).map(([prompt, version]) => [
      `Prompt, ${prompt}`,
      `version ${version}`,
    ]),
  ]
  return (
    <details className="group sheet">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-sheet px-(--pad) py-3.5 text-sm font-[550] text-muted hover:text-ink">
        How this report was made
        <ChevronDown
          aria-hidden="true"
          className="no-print size-4 transition-transform duration-150 group-open:rotate-180"
        />
      </summary>
      <dl className="grid gap-x-8 gap-y-1 px-(--pad) pb-(--pad) text-sm sm:grid-cols-[max-content_1fr]">
        {rows.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted">{name}</dt>
            <dd className="mb-1.5 sm:mb-0">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

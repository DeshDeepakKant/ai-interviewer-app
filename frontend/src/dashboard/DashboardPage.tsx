import { useQuery } from '@tanstack/react-query'
import { MessagesSquare } from 'lucide-react'
import { Link } from 'react-router'
import { interviewsQuery, projectsQuery, reportQuery, resumesQuery } from '../api/queries'
import type { Interview } from '../api/types'
import { buttonClass, linkClass } from '../components/Button'
import { Chip } from '../components/Chip'
import { EmptyState } from '../components/EmptyState'
import { LoadError, Loading, Working } from '../components/Feedback'
import { ScoreMeter, ScoreText } from '../components/ScoreMeter'
import { PageHeader, Section } from '../components/Section'
import { Stat, StatRow } from '../components/Stat'
import { Stepper, type Step } from '../components/Stepper'
import { count, formatDate, MODE_LABELS, STATUS_LABELS } from '../lib/format'
import { projectState } from '../lib/projectState'
import { formatScore, MAX_SCORE, scoreWord } from '../lib/score'
import { whyNoScore } from '../report/questions'
import { DIMENSIONS } from '../report/rubric'
import { nextStep, type Work } from './nextStep'

const RECENT = 5

/** Where a candidate lands: the next thing to do, then how it has gone so far. */
export function DashboardPage() {
  const resumes = useQuery(resumesQuery)
  const projects = useQuery(projectsQuery)
  const interviews = useQuery(interviewsQuery)
  const failed = [resumes, projects, interviews].find(({ error, data }) => error && !data)

  return (
    <>
      <PageHeader title="Dashboard" />
      {failed ? (
        <LoadError error={failed.error} onRetry={() => void failed.refetch()} />
      ) : resumes.data && projects.data && interviews.data ? (
        <Overview
          work={{ resumes: resumes.data, projects: projects.data, interviews: interviews.data }}
        />
      ) : (
        <Loading>Loading your dashboard</Loading>
      )}
    </>
  )
}

function Overview({ work }: { work: Work }) {
  const finished = work.interviews.filter(({ status }) => status === 'done')
  // One that was ended without an answer says nothing about how it has gone so far
  const scored = finished.find(({ overall }) => overall !== null)
  const latest = scored ?? finished[0]
  const title = latest === finished[0] ? 'Latest report' : 'Latest report with a score'
  return (
    <div className="space-y-5">
      <NextPanel work={work} />
      {work.interviews.length > 0 && <Figures work={work} latest={latest} />}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <RecentInterviews interviews={work.interviews} />
        {latest && <LatestReport title={title} interview={latest} />}
      </div>
    </div>
  )
}

function NextPanel({ work }: { work: Work }) {
  const next = nextStep(work)
  return (
    <section aria-labelledby="next-step" className="sheet">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 p-(--pad)">
        <div className="min-w-0" role={next.action ? undefined : 'status'}>
          <h2 id="next-step" className="text-xl leading-snug">
            {next.title}
          </h2>
          <p className="mt-1 max-w-prose text-muted">{next.text}</p>
        </div>
        {next.action ? (
          <Link to={next.action.to} className={buttonClass('primary')}>
            {next.action.label}
          </Link>
        ) : (
          <Working>In progress</Working>
        )}
      </div>
      <div className="border-t border-rule p-(--pad)">
        <Stepper label="From your resume to your report" steps={stepsOf(work, next.done)} />
      </div>
    </section>
  )
}

function stepsOf({ projects, interviews }: Work, done: number): Step[] {
  const ready = projects.filter((project) => projectState(project) === 'ready').length
  const reports = interviews.filter(({ status }) => status === 'done').length
  const steps = [
    {
      title: 'Add your projects',
      text: projects.length > 0 ? count(projects.length, 'project') : 'From a resume or a GitHub link',
    },
    {
      title: 'Analyse the code',
      text: ready > 0 ? `${ready} of ${projects.length} analysed` : 'So the questions are about your work',
    },
    {
      title: 'Take the interview',
      text: 'By voice or by typing, 10 to 60 minutes',
    },
    {
      title: 'Read your report',
      text: reports > 0 ? count(reports, 'report') : 'Scores, evidence and what to improve',
    },
  ]
  return steps.map((step, index) => ({
    ...step,
    state: index < done ? 'done' : index === done ? 'current' : 'todo',
  }))
}

function Figures({ work, latest }: { work: Work; latest: Interview | undefined }) {
  const { projects, interviews } = work
  const ready = projects.filter((project) => projectState(project) === 'ready').length
  const answered = interviews.reduce((sum, interview) => sum + interview.questions_answered, 0)
  return (
    <StatRow>
      <Stat
        label="Latest score"
        value={<Figure value={latest?.overall ?? null} />}
        note={latest?.overall ? scoreWord(latest.overall) : 'No scored interview yet'}
      />
      <Stat
        label="Areas scored"
        value={latest?.areas_assessed ?? 0}
        note={`of ${DIMENSIONS.length}, in ${latest?.overall ? 'that' : 'the latest'} report`}
      />
      <Stat label="Questions answered" value={answered} note={`in ${count(interviews.length, 'interview')}`} />
      <Stat label="Projects ready" value={ready} note={`of ${projects.length}`} />
    </StatRow>
  )
}

function Figure({ value }: { value: number | null }) {
  if (value === null) return <span className="text-muted">None</span>
  return (
    <>
      {formatScore(value)}
      <span className="text-base font-normal text-muted"> of {MAX_SCORE}</span>
    </>
  )
}

function RecentInterviews({ interviews }: { interviews: Interview[] }) {
  return (
    <Section
      title="Recent interviews"
      flush
      actions={
        interviews.length > RECENT && (
          <Link to="/interviews" className={linkClass}>
            See all {interviews.length}
          </Link>
        )
      }
    >
      {interviews.length === 0 ? (
        <EmptyState icon={MessagesSquare} title="No interviews yet">
          Each one is listed here with its score and its report.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-rule border-t border-rule">
          {interviews.slice(0, RECENT).map((interview) => (
            <InterviewRow key={interview.id} interview={interview} />
          ))}
        </ul>
      )}
    </Section>
  )
}

function InterviewRow({ interview }: { interview: Interview }) {
  const { id, status, overall } = interview
  const to = status === 'done' ? `/interviews/${id}/report` : `/interviews/${id}`
  return (
    <li className="relative flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-(--pad) py-3 hover:bg-raised">
      <div className="min-w-0">
        {/* The whole row is the link's target */}
        <Link to={to} className="font-[600] after:absolute after:inset-0">
          {interview.project_names.join(', ')}
        </Link>
        <p className="text-sm text-muted">
          {MODE_LABELS[interview.mode]}, {formatDate(interview.created_at)}
        </p>
      </div>
      {status === 'done' ? (
        <div className="w-28 shrink-0">
          <ScoreText value={overall} className="text-sm" />
          {overall !== null && <ScoreMeter value={overall} className="mt-1" />}
        </div>
      ) : (
        <Chip tone={status === 'failed' ? 'danger' : status === 'scoring' ? 'plain' : 'person'}>
          {STATUS_LABELS[status]}
        </Chip>
      )}
    </li>
  )
}

/** The five areas of one report, and the first thing to work on. */
function LatestReport({ title, interview }: { title: string; interview: Interview }) {
  const { data: report, error, refetch } = useQuery(reportQuery(interview.id))
  const scores = new Map(report?.scores.map(({ dimension, score }) => [dimension, score]))
  const improve = report?.improvements[0]
  return (
    <Section title={title} note={formatDate(interview.created_at)}>
      {error && !report && <LoadError error={error} onRetry={() => void refetch()} />}
      {!error && !report && <Loading>Loading the report</Loading>}
      {report && (
        <>
          <dl className="space-y-3">
            {DIMENSIONS.map(({ key, title }) => {
              const score = scores.get(key) ?? null
              return (
                <div key={key}>
                  <div className="flex items-baseline justify-between gap-4 text-sm">
                    <dt>{title}</dt>
                    <dd>
                      {score === null ? (
                        <span className="text-muted">{whyNoScore(key, report.questions)}</span>
                      ) : (
                        <ScoreText value={score} />
                      )}
                    </dd>
                  </div>
                  <ScoreMeter value={score} className="mt-1.5" />
                </div>
              )
            })}
          </dl>
          {improve && (
            <div className="mt-5 border-t border-rule pt-4">
              <h3 className="text-sm">Work on this first</h3>
              <p className="mt-1 text-sm text-muted">{improve.text}</p>
            </div>
          )}
          <Link to={`/interviews/${interview.id}/report`} className={`mt-5 ${buttonClass()}`}>
            Open report
          </Link>
        </>
      )}
    </Section>
  )
}

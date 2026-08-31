import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router'
import { isBeingRead, projectsQuery, resumesQuery } from '../api/queries'
import type { Resume } from '../api/types'
import { buttonClass, linkClass } from '../components/Button'
import { ErrorText, LoadError, Loading, Working } from '../components/Feedback'
import { PageHeader, Section } from '../components/Section'
import { count, formatDate, formatDateTime } from '../lib/format'
import { projectState } from '../lib/projectState'
import { ResumeUpload } from './ResumeUpload'

export function ResumePage() {
  const resumes = useQuery(resumesQuery)
  const [current, ...earlier] = resumes.data ?? [] // newest first
  return (
    <>
      <PageHeader title="Resume">
        Your projects, and what you say about them, are read from it.
      </PageHeader>
      {resumes.isPending && <Loading>Loading your resume</Loading>}
      {resumes.error && !resumes.data && (
        <LoadError error={resumes.error} onRetry={() => void resumes.refetch()} />
      )}
      {resumes.data && (
        <div
          className={`grid items-start gap-5 ${current ? 'lg:grid-cols-[minmax(0,1fr)_21rem]' : ''}`}
        >
          {current && (
            <div className="min-w-0 space-y-5">
              <CurrentResume resume={current} />
              {earlier.length > 0 && <EarlierUploads resumes={earlier} />}
            </div>
          )}
          <Section
            title={current ? 'Upload a newer one' : 'Upload your resume'}
            note={
              current ? (
                'Projects you already have stay as they are.'
              ) : (
                <>
                  No resume at hand?{' '}
                  <Link to="/projects" className={linkClass}>
                    Add a project by its GitHub URL
                  </Link>{' '}
                  instead.
                </>
              )
            }
          >
            <ResumeUpload />
          </Section>
        </div>
      )}
    </>
  )
}

function CurrentResume({ resume }: { resume: Resume }) {
  const { status, skills } = resume
  return (
    <Section title={resume.filename} note={`Uploaded ${formatDateTime(resume.created_at)}`}>
      <div role="status">
        {status === 'uploaded' && <Working>Waiting to be read</Working>}
        {status === 'parsing' && <Working>Reading projects and claims</Working>}
        {status === 'parsed' && <FoundProjects />}
      </div>
      {status === 'failed' && (
        <ErrorText
          error={`${resume.error ?? 'This resume could not be read.'} You can upload it again, or add projects by URL instead.`}
        />
      )}
      {status === 'parsed' && (
        <div className="mt-5 border-t border-rule pt-4">
          <h3 className="text-sm">Skills it mentions</h3>
          {skills.length > 0 ? (
            <ul className="mt-2.5 flex flex-wrap gap-1.5">
              {[...new Set(skills)].map((skill) => (
                <li
                  key={skill}
                  className="rounded-chip bg-raised px-2 py-0.5 text-[0.8125rem] font-[550]"
                >
                  {skill}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-sm text-muted">None were listed.</p>
          )}
        </div>
      )}
    </Section>
  )
}

/** Where the projects went, and what they still need. */
function FoundProjects() {
  const { data: projects } = useQuery(projectsQuery)
  if (!projects) return <p className="text-muted">This resume has been read.</p>
  const waiting = projects.filter((project) => projectState(project) === 'needs_repo').length
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <p>
        {projects.length === 0
          ? 'This resume has been read, but no projects were found in it. You can add them yourself.'
          : waiting === 0
            ? 'This resume has been read. Its projects are in your list.'
            : `This resume has been read. ${count(waiting, 'project')} in your list still ${waiting === 1 ? 'needs' : 'need'} a repository.`}
      </p>
      <Link to="/projects" className={buttonClass('primary')}>
        Open projects
      </Link>
    </div>
  )
}

function EarlierUploads({ resumes }: { resumes: Resume[] }) {
  return (
    <details className="group sheet px-(--pad) py-3.5">
      <summary className="-mx-1 inline-flex cursor-pointer items-center gap-1.5 rounded-chip px-1 font-[550]">
        <ChevronRight
          aria-hidden="true"
          className="size-4 text-muted transition-transform group-open:rotate-90"
        />
        Earlier uploads ({resumes.length})
      </summary>
      <ul className="mt-3 divide-y divide-rule border-t border-rule text-sm">
        {resumes.map((resume) => (
          <li
            key={resume.id}
            className="flex flex-wrap items-baseline justify-between gap-x-6 py-2.5 last:pb-0"
          >
            <span className="min-w-0">{resume.filename}</span>
            <span className="text-muted">
              {isBeingRead(resume.status) && 'Being read, '}
              {formatDate(resume.created_at)}
            </span>
          </li>
        ))}
      </ul>
    </details>
  )
}

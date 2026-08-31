import { useQuery } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { Link, useParams } from 'react-router'
import { api } from '../api/client'
import { projectsQuery } from '../api/queries'
import type { Project, Repo } from '../api/types'
import { Button, buttonClass, linkClass } from '../components/Button'
import { Chip } from '../components/Chip'
import { ErrorText, LoadError, Loading, Notice } from '../components/Feedback'
import { PageHeader, Section } from '../components/Section'
import { SignalList } from '../components/Signals'
import { parseRepoUrl } from '../lib/codeRef'
import { projectState } from '../lib/projectState'
import { ClaimList } from './ClaimList'
import { CodeSummary } from './CodeSummary'
import { ManageProject } from './ManageProject'
import { Preparation } from './Preparation'
import { ProjectStateChip } from './ProjectStatus'
import { useAnalyse, useProjectAction } from './useProjectAction'

const BACK = { to: '/projects', label: 'Projects' }

export function ProjectPage() {
  const { projectId } = useParams()
  const projects = useQuery(projectsQuery) // there is no endpoint for one project
  const project = projects.data?.find(({ id }) => id === projectId)

  if (project) return <ProjectDetails key={project.id} project={project} />
  if (projects.data) {
    return (
      <PageHeader title="This project was not found" documentTitle="Project not found" back={BACK}>
        It may have been removed, or the address is not right.
      </PageHeader>
    )
  }
  return (
    <>
      <PageHeader title="Project" back={BACK} />
      {projects.error ? (
        <LoadError error={projects.error} onRetry={() => void projects.refetch()} />
      ) : (
        <Loading>Loading the project</Loading>
      )}
    </>
  )
}

function ProjectDetails({ project }: { project: Project }) {
  const { repo, claims } = project
  const state = projectState(project)
  const analysed = repo?.status === 'done'
  const analyse = useAnalyse()
  const confirm = useProjectAction(() =>
    api('patch', '/api/v1/projects/{project_id}', {
      params: { project_id: project.id },
      body: { confirmed: true },
    }),
  )
  const failed = analyse.error ?? confirm.error
  const hasDetails = analysed || claims.length > 0
  return (
    <>
      <PageHeader
        title={project.name}
        back={BACK}
        actions={
          <>
            {!project.confirmed && (
              <Button busy={confirm.isPending} onClick={() => confirm.mutate(undefined)}>
                Confirm this is my project
              </Button>
            )}
            <MainAction
              project={project}
              busy={analyse.isPending}
              onAnalyse={(repoId) => analyse.mutate(repoId)}
            />
          </>
        }
      >
        {/* A resume often says the same in both places */}
        {!claims.some(({ text }) => text === project.description) && <p>{project.description}</p>}
        {repo && <Repository repo={repo} />}
        <div role="status" className="mt-2.5 flex flex-wrap gap-2">
          <ProjectStateChip project={project} />
          {project.confirmed && (
            <Chip tone="person" icon={Check}>
              Confirmed by you
            </Chip>
          )}
        </div>
      </PageHeader>
      {failed && (
        <div className="-mt-2 pb-5">
          <ErrorText error={failed} />
        </div>
      )}
      <div className="space-y-5">
        {state === 'no_own_code' && (
          <Notice tone="caution">
            An interview needs code that you wrote, and none of this matches your commit emails.{' '}
            <Link to="/settings" className="font-[550] underline underline-offset-4">
              Add the email you commit with
            </Link>
            , then analyse the code again.
          </Notice>
        )}
        {!analysed && <Preparation project={project} />}
        <div
          className={`grid items-start gap-5 ${hasDetails ? 'lg:grid-cols-[minmax(0,1fr)_20rem]' : ''}`}
        >
          {hasDetails && (
            <div className="min-w-0 space-y-5">
              {repo && analysed && <CodeSummary repo={repo} stack={project.stack} />}
              {claims.length > 0 && <ClaimList claims={claims} repo={repo} analysed={analysed} />}
            </div>
          )}
          <div className="min-w-0 space-y-5">
            {repo && repo.signals.length > 0 && (
              <Section
                title="Observations"
                note="These help choose what to ask about. They never affect a score."
              >
                <SignalList signals={repo.signals} />
              </Section>
            )}
            <ManageProject project={project} />
          </div>
        </div>
      </div>
    </>
  )
}

function Repository({ repo }: { repo: Repo }) {
  const link = parseRepoUrl(repo.url)
  return (
    <p translate="no" className="mt-1 font-mono text-[0.8125rem] break-all">
      {link ? (
        <a href={link.href} target="_blank" rel="noreferrer" className={linkClass}>
          {link.name}
          <span className="sr-only"> (opens GitHub in a new tab)</span>
        </a>
      ) : (
        repo.url
      )}
      {repo.commit_sha && (
        <span className="whitespace-nowrap"> at commit {repo.commit_sha.slice(0, 7)}</span>
      )}
    </p>
  )
}

/** While the repository is missing, the form below the header is the main action. */
function MainAction({
  project,
  busy,
  onAnalyse,
}: {
  project: Project
  busy: boolean
  onAnalyse: (repoId: string) => void
}) {
  const { repo } = project
  const state = projectState(project)
  if (!repo || state === 'analysing') return null
  if (state === 'ready') {
    return (
      <Link to={`/interviews/new?project=${project.id}`} className={buttonClass('primary')}>
        Set up interview
      </Link>
    )
  }
  const words =
    state === 'failed' ? 'Try again' : state === 'no_own_code' ? 'Analyse again' : 'Analyse code'
  return (
    <Button variant="primary" busy={busy} onClick={() => onAnalyse(repo.id)}>
      {words}
    </Button>
  )
}

import { Link } from 'react-router'
import type { Project } from '../api/types'
import { Button, buttonClass } from '../components/Button'
import { ErrorText } from '../components/Feedback'
import { parseRepoUrl } from '../lib/codeRef'
import { count } from '../lib/format'
import { projectState } from '../lib/projectState'
import { claimSummary } from './facts'
import { ANALYSIS_FAILED, AnalysisProgress, ProjectStateChip } from './ProjectStatus'
import { useAnalyse } from './useProjectAction'

export function ProjectRow({ project }: { project: Project }) {
  const { repo } = project
  const analyse = useAnalyse()
  return (
    <li className="relative px-(--pad) py-4 hover:bg-raised">
      <div className="grid items-center gap-x-6 gap-y-3 md:grid-cols-[minmax(0,1fr)_minmax(0,19rem)_9.5rem]">
        <div className="min-w-0">
          {/* The whole row is the link's target, except for the button */}
          <Link to={`/projects/${project.id}`} className="font-[600] after:absolute after:inset-0">
            {project.name}
          </Link>
          {repo ? (
            <p translate="no" className="truncate font-mono text-[0.8125rem] text-muted">
              {parseRepoUrl(repo.url)?.name ?? repo.url}
            </p>
          ) : (
            project.description && (
              <p className="truncate text-sm text-muted">{project.description}</p>
            )
          )}
        </div>
        <div role="status" className="min-w-0 text-sm">
          <ProjectStateChip project={project} />
          <div className="mt-1 text-muted">
            <Detail project={project} />
          </div>
        </div>
        <div className="relative justify-self-start empty:hidden md:justify-self-end">
          <NextAction
            project={project}
            busy={analyse.isPending}
            onAnalyse={(repoId) => analyse.mutate(repoId)}
          />
        </div>
      </div>
      <ErrorText error={analyse.error} />
    </li>
  )
}

function Detail({ project }: { project: Project }) {
  const { repo, claims } = project
  switch (projectState(project)) {
    case 'analysing':
      return <AnalysisProgress stage={repo?.stage ?? null} queued={repo?.status === 'queued'} />
    case 'failed':
      return <p className="line-clamp-2">{repo?.error ?? ANALYSIS_FAILED}</p>
    case 'ready':
    case 'no_own_code':
      return claims.length > 0 && <p>{claimSummary(claims)}</p>
    default:
      return claims.length > 0 && <p>{count(claims.length, 'resume claim')} to check</p>
  }
}

/** The one thing to do next with a project. */
function NextAction({
  project,
  busy,
  onAnalyse,
}: {
  project: Project
  busy: boolean
  onAnalyse: (repoId: string) => void
}) {
  const { repo } = project
  const page = `/projects/${project.id}`
  if (!repo) {
    return (
      <Link to={page} className={buttonClass('secondary', 'sm')}>
        Add repository
        <For name={project.name} />
      </Link>
    )
  }
  const state = projectState(project)
  if (state === 'analysing') return null
  if (state === 'no_own_code') {
    return (
      <Link to={page} className={buttonClass('secondary', 'sm')}>
        See what to do
        <For name={project.name} />
      </Link>
    )
  }
  if (state === 'ready') {
    return (
      <Link to={`/interviews/new?project=${project.id}`} className={buttonClass('secondary', 'sm')}>
        Set up interview
        <For name={project.name} />
      </Link>
    )
  }
  return (
    <Button size="sm" busy={busy} onClick={() => onAnalyse(repo.id)}>
      {state === 'failed' ? 'Try again' : 'Analyse code'}
      <For name={project.name} />
    </Button>
  )
}

/** Tells the same buttons in different rows apart for a screen reader. */
const For = ({ name }: { name: string }) => <span className="sr-only"> for {name}</span>

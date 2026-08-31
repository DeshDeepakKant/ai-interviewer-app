import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronRight } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { api } from '../api/client'
import { isAnalysing, projectsQuery } from '../api/queries'
import type { Claim, Project, Repo } from '../api/types'
import { Button, linkClass } from '../components/Button'
import { Chip } from '../components/Chip'
import { CodeRef } from '../components/CodeRef'
import { ConfirmAction } from '../components/ConfirmAction'
import { ErrorText, Working } from '../components/Feedback'
import { Field } from '../components/Field'
import { SignalList } from '../components/Signals'
import { Steps } from '../components/Steps'
import { formatPercent, formatStat, label } from '../lib/format'

/** Runs an API call that changes a project, then reloads the list. */
function useProjectAction<T>(action: (input: T) => Promise<unknown>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: action,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey }),
  })
}

export function ProjectEntry({ project }: { project: Project }) {
  const { repo } = project
  const params = { project_id: project.id }
  const [relinking, setRelinking] = useState(false)
  const confirm = useProjectAction(() =>
    api('patch', '/api/v1/projects/{project_id}', { params, body: { confirmed: true } }),
  )
  const analyse = useProjectAction((repo_id: string) =>
    api('post', '/api/v1/repos/{repo_id}/analyze', { params: { repo_id } }),
  )
  const remove = useProjectAction(() =>
    api('delete', '/api/v1/projects/{project_id}', { params }),
  )
  return (
    <li className="py-8 first:pt-1">
      <article aria-labelledby={`project-${project.id}`}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <h3 id={`project-${project.id}`} className="text-xl leading-tight">
            {project.name}
          </h3>
          {project.confirmed ? (
            <Chip tone="person" icon={Check}>
              Confirmed by you
            </Chip>
          ) : (
            <Chip>Not confirmed</Chip>
          )}
        </div>
        {project.description && <p className="mt-1.5 max-w-prose">{project.description}</p>}
        {project.stack.length > 0 && (
          <p className="mt-0.5 text-sm text-muted">{project.stack.join(', ')}</p>
        )}

        {!repo || relinking ? (
          <LinkRepo project={project} onDone={repo ? () => setRelinking(false) : undefined} />
        ) : (
          <RepoPanel repo={repo} projectName={project.name} />
        )}
        <Claims claims={project.claims} repo={repo} />

        <div className="mt-6 flex flex-wrap items-start gap-2">
          {repo && !relinking && !isAnalysing(repo.status) && (
            <>
              <Button
                variant={repo.status === 'pending' ? 'primary' : 'secondary'}
                busy={analyse.isPending}
                onClick={() => analyse.mutate(repo.id)}
              >
                {ANALYSE_LABELS[repo.status]}
              </Button>
              <Button onClick={() => setRelinking(true)}>Change repository</Button>
            </>
          )}
          {!project.confirmed && (
            <Button
              variant={repo?.status === 'done' ? 'primary' : 'secondary'}
              busy={confirm.isPending}
              onClick={() => confirm.mutate(undefined)}
            >
              Confirm this is my project
            </Button>
          )}
          <ConfirmAction
            trigger="Remove"
            question={`Remove ${project.name}?`}
            detail="This deletes the project, its claims and the analysis of its code."
            confirm="Remove project"
            cancel="Keep it"
            danger
            onConfirm={() => remove.mutateAsync(undefined)}
          />
        </div>
        <ErrorText error={analyse.error ?? confirm.error} />
      </article>
    </li>
  )
}

const ANALYSE_LABELS: Record<Repo['status'], string> = {
  pending: 'Start analysis',
  queued: 'Start analysis',
  running: 'Start analysis',
  done: 'Analyse again',
  failed: 'Try again',
}

function RepoPanel({ repo, projectName }: { repo: Repo; projectName: string }) {
  return (
    <div className="mt-4">
      <p translate="no" className="font-mono text-[0.8125rem] break-all">
        {repo.url}
        {repo.commit_sha && (
          <>
            {' '}
            <span className="whitespace-nowrap text-muted">@ {repo.commit_sha.slice(0, 7)}</span>
          </>
        )}
      </p>
      <div role="status" className="mt-3">
        {repo.status === 'pending' && (
          <p className="text-muted">Linked. The code has not been read yet.</p>
        )}
        {repo.status === 'queued' && <Working>Waiting for an analysis slot</Working>}
        {repo.status === 'running' && <Progress stage={repo.stage} />}
        {repo.status === 'done' && <p className="sr-only">Analysis of {projectName} finished.</p>}
      </div>
      {repo.status === 'failed' && (
        <ErrorText error={repo.error ?? 'The analysis failed. Try it again.'} />
      )}
      {repo.status === 'done' && <Analysis repo={repo} />}
    </div>
  )
}

/** The stages the worker reports, in order. One that is not listed still shows as text. */
const STAGES = [
  'Cloning the repository',
  'Reading files and history',
  'Parsing code',
  'Indexing code for search',
  'Summarising the important parts',
  'Matching resume claims to code',
]

function Progress({ stage }: { stage: string | null }) {
  const reached = STAGES.indexOf(stage ?? '') + 1
  return (
    <>
      <Working>{stage ?? 'Reading the code'}</Working>
      {reached > 0 && <Steps value={reached} max={STAGES.length} className="mt-3 max-w-sm" />}
    </>
  )
}

function LinkRepo({ project, onDone }: { project: Project; onDone?: () => void }) {
  const [url, setUrl] = useState(project.repo?.url ?? '')
  const link = useProjectAction((value: string) =>
    api('post', '/api/v1/projects/{project_id}/repo', {
      params: { project_id: project.id },
      body: { url: value },
    }),
  )
  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!link.isPending) link.mutate(url.trim(), { onSuccess: onDone })
  }
  return (
    <form onSubmit={onSubmit} className="mt-5 max-w-prose">
      <Field
        label={`Repository for ${project.name}`}
        hint={
          project.repo
            ? 'Changing it discards the current analysis.'
            : 'Link the code so questions can be about it.'
        }
        type="url"
        required
        maxLength={300}
        placeholder="https://github.com/you/project"
        value={url}
        onChange={(event) => setUrl(event.target.value)}
      />
      <ErrorText error={link.error} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="submit" variant="primary" busy={link.isPending}>
          {project.repo ? 'Change repository' : 'Link repository'}
        </Button>
        {onDone && <Button onClick={onDone}>Cancel</Button>}
      </div>
    </form>
  )
}

// The database does not keep the order the figures were saved in
const STAT_ORDER = ['commits', 'contributors', 'files', 'functions', 'classes']

function statRank(key: string): number {
  const rank = STAT_ORDER.indexOf(key)
  return rank === -1 ? STAT_ORDER.length : rank
}

function Analysis({ repo }: { repo: Repo }) {
  const { authored_share: authored, chunks_total: total, chunks_indexed: read, ...rest } = repo.stats
  const stats = Object.entries(rest).toSorted(([a], [b]) => statRank(a) - statRank(b))
  const partlyRead = typeof total === 'number' && typeof read === 'number' && read < total
  return (
    <div className="space-y-5">
      {repo.summary && <p className="max-w-prose">{repo.summary}</p>}
      <dl className="flex flex-wrap gap-x-8 gap-y-4">
        {typeof authored === 'number' && (
          <div className="w-52">
            <dt className="text-sm text-muted">Authored share</dt>
            <dd className="text-lg font-[600] text-pen tabular-nums">{formatPercent(authored)}</dd>
            <div aria-hidden="true" className="mt-1.5 h-1.5 rounded-full bg-rule">
              <div
                className="h-full rounded-full bg-pen"
                style={{ width: formatPercent(authored) }}
              />
            </div>
          </div>
        )}
        {stats.map(([key, value]) => (
          <div key={key}>
            <dt className="text-sm text-muted">{label(key)}</dt>
            <dd className="text-lg font-[600] tabular-nums">{formatStat(key, value)}</dd>
          </div>
        ))}
      </dl>
      {partlyRead && (
        <p className="max-w-prose text-sm text-muted">
          This repository is too large to read in full. {formatPercent(read / total)} of its code was
          read, starting with yours.
        </p>
      )}
      {repo.signals.length > 0 && (
        <details className="group">
          <summary className={`inline-flex items-center gap-1.5 ${linkClass}`}>
            <ChevronRight
              aria-hidden="true"
              className="size-4 transition-transform group-open:rotate-90"
            />
            Observations about this repository ({repo.signals.length})
          </summary>
          <div className="mt-3 rounded-inset bg-soft p-4">
            <p className="mb-4 text-sm text-muted">
              These help choose what to ask about. They never affect a score.
            </p>
            <SignalList signals={repo.signals} />
          </div>
        </details>
      )}
    </div>
  )
}

function Claims({ claims, repo }: { claims: Claim[]; repo: Repo | null }) {
  if (claims.length === 0) return null
  return (
    <div className="mt-7">
      <h4 className="font-[600]">Claims from your resume</h4>
      <ul className="mt-1 divide-y divide-rule">
        {claims.map((claim) => (
          <li
            key={claim.id}
            className="grid gap-x-8 gap-y-2 py-3.5 md:grid-cols-[minmax(0,1fr)_minmax(0,17rem)]"
          >
            <p>{claim.text}</p>
            <div className="text-sm">
              {claim.status === 'supported' ? (
                <>
                  <Chip tone="evidence" icon={Check}>
                    Supported by code
                  </Chip>
                  <ul className="mt-1.5 space-y-1.5">
                    {claim.evidence.map((reference, index) => (
                      <li key={index}>
                        <CodeRef value={reference} repo={repo} />
                      </li>
                    ))}
                  </ul>
                </>
              ) : (
                <>
                  <Chip tone="caution">Unverified</Chip>
                  <p className="mt-1 text-muted">
                    {repo?.status === 'done'
                      ? 'You may be asked about it.'
                      : 'The code has not been read yet.'}
                  </p>
                </>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

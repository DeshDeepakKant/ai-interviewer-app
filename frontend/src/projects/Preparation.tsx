import { api } from '../api/client'
import type { Project } from '../api/types'
import { ErrorText } from '../components/Feedback'
import { Section } from '../components/Section'
import { Stepper, type Step } from '../components/Stepper'
import { projectState } from '../lib/projectState'
import { ANALYSIS_FAILED, AnalysisProgress } from './ProjectStatus'
import { RepositoryForm } from './RepositoryForm'
import { useProjectAction } from './useProjectAction'

/** What is still missing before an interview about this project. */
export function Preparation({ project }: { project: Project }) {
  const { repo } = project
  const state = projectState(project)
  const steps: Step[] = [
    {
      title: 'Add the repository',
      text: 'A public one on GitHub',
      state: repo ? 'done' : 'current',
    },
    {
      title: 'Analyse the code',
      text: 'It is read, never run. Takes a few minutes',
      state: repo ? 'current' : 'todo',
    },
    {
      title: 'Set up the interview',
      text: 'By voice or by typing, 10 to 60 minutes',
      state: 'todo',
    },
  ]
  return (
    <Section title="Before an interview">
      <Stepper label="Before an interview" steps={steps} />
      {!repo && (
        <div className="mt-6 border-t border-rule pt-5">
          <LinkRepository project={project} />
        </div>
      )}
      <div role="status">
        {repo && state === 'analysing' && (
          <div className="mt-5">
            <AnalysisProgress stage={repo.stage} queued={repo.status === 'queued'} />
            <p className="mt-2 text-sm text-muted">You can leave this page.</p>
          </div>
        )}
      </div>
      {state === 'failed' && (
        <div className="mt-5">
          <ErrorText error={repo?.error ?? ANALYSIS_FAILED} />
        </div>
      )}
    </Section>
  )
}

/** Adds the repository of a project, or swaps it for another one. */
export function LinkRepository({ project, onClose }: { project: Project; onClose?: () => void }) {
  const link = useProjectAction((url: string) =>
    api('post', '/api/v1/projects/{project_id}/repo', {
      params: { project_id: project.id },
      body: { url },
    }),
  )
  return (
    <RepositoryForm
      hint={
        project.repo
          ? 'Changing it discards the current analysis.'
          : 'Where the code of this project is'
      }
      initialUrl={project.repo?.url}
      primary={!project.repo}
      submit={project.repo ? 'Change repository' : 'Add repository'}
      onSubmit={(url) => link.mutateAsync(url).then(onClose)}
      onCancel={onClose}
    />
  )
}

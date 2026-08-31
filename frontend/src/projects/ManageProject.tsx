import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { api } from '../api/client'
import { projectsQuery } from '../api/queries'
import type { Project } from '../api/types'
import { Button } from '../components/Button'
import { ConfirmAction } from '../components/ConfirmAction'
import { ErrorText } from '../components/Feedback'
import { Section } from '../components/Section'
import { projectState } from '../lib/projectState'
import { LinkRepository } from './Preparation'
import { useAnalyse } from './useProjectAction'

/** The rare and the destructive actions, away from the main one. */
export function ManageProject({ project }: { project: Project }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { repo } = project
  const state = projectState(project)
  const analyse = useAnalyse()

  const remove = async () => {
    await api('delete', '/api/v1/projects/{project_id}', { params: { project_id: project.id } })
    void navigate('/projects')
    await queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey })
  }

  // Without any code of theirs, analysing again is the main action and at the top of the page
  const canAnalyseAgain = state === 'ready'
  return (
    <Section
      title="Manage project"
      note={canAnalyseAgain && 'Analyse again after new commits or a change to your commit emails.'}
    >
      <div className="flex flex-wrap items-start gap-2.5">
        {repo && canAnalyseAgain && (
          <Button busy={analyse.isPending} onClick={() => analyse.mutate(repo.id)}>
            Analyse again
          </Button>
        )}
        {repo && state !== 'analysing' && <ChangeRepository project={project} />}
        <ConfirmAction
          trigger="Remove project"
          question={`Remove ${project.name}?`}
          detail="This deletes the project, its claims and the analysis of its code."
          confirm="Remove it"
          cancel="Keep it"
          danger
          onConfirm={remove}
        />
      </div>
      <ErrorText error={analyse.error} />
    </Section>
  )
}

function ChangeRepository({ project }: { project: Project }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)

  useEffect(() => {
    if (wasOpen.current && !open) trigger.current?.focus()
    wasOpen.current = open
  }, [open])

  if (open) {
    return (
      <div className="w-full">
        <LinkRepository project={project} onClose={() => setOpen(false)} />
      </div>
    )
  }
  return (
    <Button ref={trigger} onClick={() => setOpen(true)}>
      Change repository
    </Button>
  )
}

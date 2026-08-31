import { useQuery } from '@tanstack/react-query'
import { FolderGit2, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { api } from '../api/client'
import { isBeingRead, projectsQuery, resumesQuery } from '../api/queries'
import { Button, buttonClass } from '../components/Button'
import { EmptyState } from '../components/EmptyState'
import { LoadError, Loading, Working } from '../components/Feedback'
import { PageHeader, Section } from '../components/Section'
import { nameFromUrl } from './facts'
import { ProjectRow } from './ProjectRow'
import { RepositoryForm } from './RepositoryForm'
import { useProjectAction } from './useProjectAction'

export function ProjectsPage() {
  const projects = useQuery(projectsQuery)
  const resumes = useQuery(resumesQuery)
  const reading = resumes.data?.some(({ status }) => isBeingRead(status)) ?? false
  const [adding, setAdding] = useState(false)
  const addButton = useRef<HTMLButtonElement>(null)
  const wasAdding = useRef(false)

  useEffect(() => {
    if (wasAdding.current && !adding) addButton.current?.focus()
    wasAdding.current = adding
  }, [adding])

  const openForm = () => setAdding(true)
  const listed = projects.data?.toReversed() ?? [] // newest first, so what was just added is on top
  const empty = projects.data?.length === 0
  return (
    <>
      <PageHeader
        title="Projects"
        actions={
          !adding &&
          listed.length > 0 && (
            <Button ref={addButton} variant="primary" onClick={openForm}>
              <Plus aria-hidden="true" className="size-4" />
              Add project
            </Button>
          )
        }
      >
        An interview is about the code behind these. It is read, never run.
      </PageHeader>
      <div role="status">
        {reading && (
          <Working className="pb-5">
            Reading your resume. Its projects appear here when that is done
          </Working>
        )}
      </div>
      <div className="space-y-5">
        {adding && <AddProject onClose={() => setAdding(false)} />}
        {projects.isPending && <Loading>Loading your projects</Loading>}
        {projects.error && !projects.data && (
          <LoadError error={projects.error} onRetry={() => void projects.refetch()} />
        )}
        {empty && !adding && !reading && (
          <div className="sheet">
            <EmptyState
              icon={FolderGit2}
              title="No projects yet"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Link to="/resume" className={buttonClass('primary')}>
                    Upload resume
                  </Link>
                  <Button ref={addButton} onClick={openForm}>
                    Add project
                  </Button>
                </div>
              }
            >
              Upload a resume to have its projects listed here, or add one by its GitHub URL.
            </EmptyState>
          </div>
        )}
        {listed.length > 0 && (
          <ul aria-label="Projects" className="sheet divide-y divide-rule overflow-hidden">
            {listed.map((project) => (
              <ProjectRow key={project.id} project={project} />
            ))}
          </ul>
        )}
      </div>
    </>
  )
}

function AddProject({ onClose }: { onClose: () => void }) {
  const add = useProjectAction((repo_url: string) =>
    api('post', '/api/v1/projects', {
      body: { name: nameFromUrl(repo_url) || repo_url, description: '', repo_url },
    }),
  )
  return (
    <Section title="Add a project">
      <RepositoryForm
        hint="A public repository. The project is named after it."
        submit="Add project"
        onSubmit={(url) => add.mutateAsync(url).then(onClose)}
        onCancel={onClose}
      />
    </Section>
  )
}

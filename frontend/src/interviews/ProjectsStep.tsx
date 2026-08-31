import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import type { Project } from '../api/types'
import { Button, linkClass } from '../components/Button'
import { ErrorText } from '../components/Feedback'
import { Section } from '../components/Section'
import { PROJECT_STATE_LABELS, projectState } from '../lib/projectState'
import { Option, optionInputClass } from './Option'

const MAX_PROJECTS = 5

export function ProjectsStep({
  ready,
  notReady,
  chosen,
  onChange,
  onNext,
}: {
  ready: Project[]
  notReady: Project[]
  /** Ids. */
  chosen: string[]
  onChange: (ids: string[]) => void
  onNext: () => void
}) {
  const [problem, setProblem] = useState<string | null>(null)
  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (chosen.length === 0) setProblem('Choose at least one project.')
    else if (chosen.length > MAX_PROJECTS) setProblem(`Choose at most ${MAX_PROJECTS} projects.`)
    else onNext()
  }
  return (
    <Section
      title="Which projects should the questions be about?"
      note={`Choose up to ${MAX_PROJECTS}. With fewer projects the questions go deeper.`}
    >
      <form onSubmit={onSubmit}>
        <fieldset>
          <legend className="sr-only">Projects</legend>
          <div className="grid gap-2 md:grid-cols-2">
            {ready.map((project) => (
              <Option key={project.id} title={project.name} text={project.stack.join(', ')}>
                <input
                  type="checkbox"
                  className={optionInputClass}
                  checked={chosen.includes(project.id)}
                  onChange={(event) => {
                    setProblem(null)
                    onChange(
                      event.target.checked
                        ? [...chosen, project.id]
                        : chosen.filter((id) => id !== project.id),
                    )
                  }}
                />
              </Option>
            ))}
          </div>
        </fieldset>
        <ErrorText error={problem} />
        <Button type="submit" variant="primary" className="mt-5">
          Continue
        </Button>
      </form>
      {notReady.length > 0 && (
        <div className="mt-7">
          <h3 className="text-sm">Not ready yet</h3>
          <NotReady projects={notReady} className="mt-2" />
        </div>
      )}
    </Section>
  )
}

/** Projects that cannot be asked about yet, with what each one needs. */
export function NotReady({
  projects,
  className = '',
}: {
  projects: Project[]
  className?: string
}) {
  return (
    <ul className={`divide-y divide-rule border-y border-rule ${className}`}>
      {projects.map((project) => {
        const state = projectState(project)
        return (
          <li key={project.id} className="flex flex-wrap items-baseline justify-between gap-x-6 py-2.5">
            <p className="min-w-0">
              <Link to={`/projects/${project.id}`} className={linkClass}>
                {project.name}
              </Link>
            </p>
            <p className={`text-sm ${state === 'failed' ? 'text-danger' : 'text-muted'}`}>
              {PROJECT_STATE_LABELS[state]}
            </p>
          </li>
        )
      })}
    </ul>
  )
}

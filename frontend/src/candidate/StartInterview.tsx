import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { api } from '../api/client'
import { interviewsQuery, projectsQuery } from '../api/queries'
import type { InterviewCreate, InterviewMode, Project } from '../api/types'
import { Button } from '../components/Button'
import { ErrorText } from '../components/Feedback'
import { Select } from '../components/Field'
import { Section } from '../components/Section'

const MAX_PROJECTS = 5
const TIME_LIMITS_MIN = [10, 15, 20, 30, 45, 60]

const MODES: { value: InterviewMode; title: string; text: string }[] = [
  {
    value: 'interview',
    title: 'Interview',
    text: 'For real. A reviewer reads the report and makes the decision.',
  },
  {
    value: 'practice',
    title: 'Practice',
    text: 'After each answer you see what you covered and what you missed.',
  },
]

export function StartInterview() {
  const projects = useQuery(projectsQuery)
  if (!projects.data) return null // the list of projects shows the loading or the error
  const analysed = projects.data.filter(({ repo }) => repo?.status === 'done')
  return (
    <Section title="Start an interview" on={analysed.length > 0 ? 'act' : 'sheet'}>
      {analysed.length > 0 ? (
        <StartForm analysed={analysed} />
      ) : (
        <p className="max-w-prose text-muted">
          An interview needs at least one project whose code has been analysed. Add a project below
          and start its analysis. This form appears when it finishes.
        </p>
      )}
    </Section>
  )
}

function StartForm({ analysed }: { analysed: Project[] }) {
  const id = useId()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [choice, setChoice] = useState<string[] | null>(null)
  const [mode, setMode] = useState<InterviewMode>('interview')
  const [minutes, setMinutes] = useState(30)
  const [problem, setProblem] = useState<string | null>(null)

  const start = useMutation({
    mutationFn: (body: InterviewCreate) => api('post', '/api/v1/interviews', { body }),
    onSuccess: (interview) => {
      void queryClient.invalidateQueries({ queryKey: interviewsQuery.queryKey, exact: true })
      void navigate(`/interviews/${interview.id}`)
    },
  })

  const ready = analysed.filter(({ confirmed }) => confirmed)
  // A single project needs no choosing
  const chosen = choice ?? (ready.length === 1 ? ready.map((project) => project.id) : [])

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    // A project chosen earlier may have been removed or re-linked since
    const project_ids = chosen.filter((projectId) => ready.some((p) => p.id === projectId))
    const found =
      project_ids.length === 0
        ? 'Choose at least one project.'
        : project_ids.length > MAX_PROJECTS
          ? `Choose at most ${MAX_PROJECTS} projects.`
          : null
    setProblem(found)
    if (!found && !start.isPending) start.mutate({ project_ids, mode, time_limit_s: minutes * 60 })
  }

  return (
    <form onSubmit={onSubmit}>
      <div className="grid gap-x-8 gap-y-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_13rem]">
        <fieldset className="min-w-0">
          <legend className="font-[550]">Projects to talk about</legend>
          <div className="mt-2 space-y-2">
            {analysed.map((project) => (
              <Option
                key={project.id}
                title={project.name}
                text={project.confirmed ? null : 'Confirm this is your project first.'}
              >
                <input
                  type="checkbox"
                  className="size-4 shrink-0 translate-y-0.5 accent-[var(--act)]"
                  disabled={!project.confirmed}
                  checked={project.confirmed && chosen.includes(project.id)}
                  onChange={(event) =>
                    setChoice(
                      event.target.checked
                        ? [...chosen, project.id]
                        : chosen.filter((other) => other !== project.id),
                    )
                  }
                />
              </Option>
            ))}
          </div>
        </fieldset>

        <fieldset className="min-w-0">
          <legend className="font-[550]">Kind</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {MODES.map(({ value, title, text }) => (
              <Option key={value} title={title} text={text}>
                <input
                  type="radio"
                  name="mode"
                  className="size-4 shrink-0 translate-y-0.5 accent-[var(--act)]"
                  value={value}
                  checked={mode === value}
                  onChange={() => setMode(value)}
                />
              </Option>
            ))}
          </div>
        </fieldset>

        <div>
          <label htmlFor={id} className="font-[550]">
            Time limit
          </label>
          <Select
            id={id}
            className="mt-2"
            value={minutes}
            onChange={(event) => setMinutes(Number(event.target.value))}
          >
            {TIME_LIMITS_MIN.map((option) => (
              <option key={option} value={option}>
                {option} minutes
              </option>
            ))}
          </Select>
          <Button type="submit" variant="primary" className="mt-3 w-full" busy={start.isPending}>
            Set up interview
          </Button>
          <p className="mt-2 text-sm text-muted">
            The clock starts on the next page, when you say so.
          </p>
        </div>
      </div>
      <ErrorText error={problem ?? start.error} />
    </form>
  )
}

/** A checkbox or radio button with room around it. The whole tile can be pressed. */
function Option({
  title,
  text,
  children,
}: {
  title: string
  text: string | null
  children: ReactNode
}) {
  return (
    <label className="option">
      {children}
      <span className="min-w-0">
        <span className="font-[550]">{title}</span>
        {text && <span className="block text-sm text-muted">{text}</span>}
      </span>
    </label>
  )
}

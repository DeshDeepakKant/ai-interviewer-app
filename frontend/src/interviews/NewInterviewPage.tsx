import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FolderGit2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { api } from '../api/client'
import { configQuery, interviewsQuery, projectsQuery } from '../api/queries'
import type { InterviewCreate, InterviewMode, Project } from '../api/types'
import { buttonClass, linkClass } from '../components/Button'
import { EmptyState } from '../components/EmptyState'
import { LoadError, Loading } from '../components/Feedback'
import { PageHeader } from '../components/Section'
import { Stepper, type Step } from '../components/Stepper'
import { MODE_LABELS } from '../lib/format'
import { projectState } from '../lib/projectState'
import { DevicesStep } from './DevicesStep'
import { KindStep } from './KindStep'
import { NotReady, ProjectsStep } from './ProjectsStep'

const RECOMMENDED_MIN = 30

export function NewInterviewPage() {
  const projects = useQuery(projectsQuery)
  return (
    <>
      <PageHeader title="Set up interview" back={{ to: '/interviews', label: 'Interviews' }} />
      {projects.isPending ? (
        <Loading>Loading your projects</Loading>
      ) : !projects.data ? (
        <LoadError error={projects.error} onRetry={() => void projects.refetch()} />
      ) : projects.data.some(isReady) ? (
        <Setup projects={projects.data} />
      ) : (
        <NothingReady projects={projects.data} />
      )}
    </>
  )
}

const isReady = (project: Project) => projectState(project) === 'ready'

function NothingReady({ projects }: { projects: Project[] }) {
  if (projects.length === 0) {
    return (
      <div className="sheet">
        <EmptyState
          icon={FolderGit2}
          title="Add a project first"
          action={
            <Link to="/projects" className={buttonClass('primary')}>
              Go to projects
            </Link>
          }
        >
          The questions are about code you wrote, so an interview needs a project whose repository
          has been analysed.
        </EmptyState>
      </div>
    )
  }
  return (
    <div className="sheet p-(--pad)">
      <h2 className="text-[1.0625rem]">No project is ready yet</h2>
      <p className="mt-1 max-w-prose text-muted">
        The questions are about code you wrote, so an interview needs a project whose repository has
        been analysed and has code of yours in it. This page moves on by itself when one is ready.
      </p>
      <NotReady projects={projects} className="mt-4" />
    </div>
  )
}

function Setup({ projects }: { projects: Project[] }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const voice = useQuery(configQuery).data?.voice_enabled ?? false
  const ready = projects.filter(isReady)
  const [params] = useSearchParams()
  const [step, setStep] = useState(0)
  const [choice, setChoice] = useState<string[] | null>(null)
  const [mode, setMode] = useState<InterviewMode>('interview')
  const [minutes, setMinutes] = useState(RECOMMENDED_MIN)
  const panel = useFocusOnChange(step)

  const start = useMutation({
    mutationFn: (body: InterviewCreate) => api('post', '/api/v1/interviews', { body }),
    onSuccess: (interview) => {
      void queryClient.invalidateQueries({ queryKey: interviewsQuery.queryKey, exact: true })
      void navigate(`/interviews/${interview.id}`)
    },
  })

  // Until something is chosen here: the project that linked here, or the only one there is
  const linked = ready.filter(({ id }) => id === params.get('project'))
  const suggested = linked.length > 0 ? linked : ready.length === 1 ? ready : []
  // One chosen earlier may have been removed since
  const chosen = choice ? ready.filter(({ id }) => choice.includes(id)) : suggested

  const guide: Omit<Step, 'state'>[] = [
    {
      title: 'Choose projects',
      text: step > 0 ? chosen.map(({ name }) => name).join(', ') : 'What the questions are about',
    },
    {
      title: 'Choose the kind and length',
      text: step > 1 ? `${MODE_LABELS[mode]}, ${minutes} minutes` : 'For real or for practice',
    },
    {
      title: voice ? 'Check your devices' : 'Check your camera',
      text: voice ? 'Camera, microphone and full screen' : 'And full screen',
    },
  ]

  return (
    <div className="space-y-5">
      <div className="sheet p-(--pad)">
        <Stepper
          label="Steps to set up an interview"
          steps={guide.map((item, index) => ({
            ...item,
            state: index < step ? 'done' : index === step ? 'current' : 'todo',
            action: index < step && (
              <button type="button" className={`text-sm ${linkClass}`} onClick={() => setStep(index)}>
                Change<span className="sr-only">: {item.title}</span>
              </button>
            ),
          }))}
        />
      </div>
      <div ref={panel} tabIndex={-1} className="outline-none">
        {step === 0 && (
          <ProjectsStep
            ready={ready}
            notReady={projects.filter((project) => !isReady(project))}
            chosen={chosen.map(({ id }) => id)}
            onChange={setChoice}
            onNext={() => setStep(1)}
          />
        )}
        {step === 1 && (
          <KindStep
            mode={mode}
            onMode={setMode}
            minutes={minutes}
            onMinutes={setMinutes}
            recommended={RECOMMENDED_MIN}
            onBack={() => setStep(0)}
            onNext={() => setStep(2)}
          />
        )}
        {step === 2 && (
          <DevicesStep
            voice={voice}
            starting={start.isPending}
            error={start.error}
            onBack={() => {
              start.reset()
              setStep(1)
            }}
            onStart={() =>
              start.mutate({
                project_ids: chosen.map(({ id }) => id),
                mode,
                time_limit_s: minutes * 60,
              })
            }
          />
        )}
      </div>
    </div>
  )
}

/** Moves the focus to the next step's panel, because the button that was pressed is gone. */
function useFocusOnChange(step: number) {
  const panel = useRef<HTMLDivElement>(null)
  const previous = useRef(step)
  useEffect(() => {
    if (previous.current === step) return
    previous.current = step
    panel.current?.focus()
  }, [step])
  return panel
}

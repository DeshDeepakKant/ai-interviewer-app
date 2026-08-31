import type { Project } from '../api/types'
import { Chip, type ChipTone } from '../components/Chip'
import { Working } from '../components/Feedback'
import { Steps } from '../components/Steps'
import { PROJECT_STATE_LABELS, projectState, type ProjectState } from '../lib/projectState'

const TONES: Record<ProjectState, ChipTone> = {
  needs_repo: 'person',
  to_analyse: 'person',
  analysing: 'plain',
  failed: 'danger',
  no_own_code: 'caution',
  ready: 'plain',
}

export function ProjectStateChip({ project }: { project: Project }) {
  const state = projectState(project)
  return <Chip tone={TONES[state]}>{PROJECT_STATE_LABELS[state]}</Chip>
}

/** Shown when the server did not say why. */
export const ANALYSIS_FAILED = 'The analysis failed. Try it again.'

/** The stages the worker reports, in order. One that is not listed still shows as text. */
const STAGES = [
  'Cloning the repository',
  'Reading files and history',
  'Parsing code',
  'Indexing code for search',
  'Summarising the important parts',
  'Matching resume claims to code',
]

/** What a queued or running analysis is doing. */
export function AnalysisProgress({ stage, queued }: { stage: string | null; queued: boolean }) {
  if (queued) return <Working>Waiting for an analysis slot</Working>
  const reached = STAGES.indexOf(stage ?? '') + 1
  return (
    <>
      <Working>{stage ?? 'Reading the code'}</Working>
      {reached > 0 && (
        <Steps value={reached} max={STAGES.length} className="mt-2 max-w-sm text-pen" />
      )}
    </>
  )
}

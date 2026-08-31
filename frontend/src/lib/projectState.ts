import { isAnalysing } from '../api/queries'
import type { Project } from '../api/types'

export type ProjectState =
  | 'needs_repo'
  | 'to_analyse'
  | 'analysing'
  | 'failed'
  /** Analysed, but nothing in it was written with one of the user's emails. */
  | 'no_own_code'
  | 'ready'

/** How far a project is on its way to an interview. Every page asks here, so they all agree. */
export function projectState({ repo }: Project): ProjectState {
  if (!repo) return 'needs_repo'
  if (isAnalysing(repo.status)) return 'analysing'
  if (repo.status === 'failed') return 'failed'
  if (repo.status !== 'done') return 'to_analyse'
  return repo.stats.authored_share === 0 ? 'no_own_code' : 'ready'
}

export const PROJECT_STATE_LABELS: Record<ProjectState, string> = {
  needs_repo: 'Needs a repository',
  to_analyse: 'Ready to analyse',
  analysing: 'Analysing',
  failed: 'Analysis failed',
  no_own_code: 'None of your code found',
  ready: 'Ready for an interview',
}

import type { Interview, Project, Resume } from '../api/types'
import { projectState } from '../lib/projectState'

export interface NextStep {
  title: string
  text: string
  /** Missing while there is nothing to do but wait. */
  action?: { to: string; label: string }
  /** How many of the four steps are complete. */
  done: number
}

export interface Work {
  resumes: Resume[]
  projects: Project[]
  interviews: Interview[]
}

/** The one thing to do now. Interviews first: those are waiting for the candidate. */
export function nextStep(work: Work): NextStep {
  return interviewStep(work.interviews) ?? preparationStep(work)
}

function interviewStep(interviews: Interview[]): NextStep | null {
  const [open] = interviews.filter(({ status }) => status === 'active' || status === 'created')
  if (open?.status === 'active') {
    return {
      title: 'Finish your interview',
      text: `Your interview about ${open.project_names.join(', ')} is still open and its clock is running.`,
      action: { to: `/interviews/${open.id}`, label: 'Continue interview' },
      done: 2,
    }
  }
  if (open) {
    return {
      title: 'Begin your interview',
      text: `Your interview about ${open.project_names.join(', ')} is set up. The clock starts when you begin.`,
      action: { to: `/interviews/${open.id}`, label: 'Go to interview' },
      done: 2,
    }
  }
  const latest = interviews[0]
  if (latest?.status === 'scoring') {
    return {
      title: 'Your answers are being scored',
      text: 'This usually takes a minute or two. The report appears here by itself.',
      done: 3,
    }
  }
  if (latest?.status === 'failed') {
    return {
      title: 'Score your last interview again',
      text: 'Your answers are saved, but scoring them failed.',
      action: { to: `/interviews/${latest.id}`, label: 'Open interview' },
      done: 3,
    }
  }
  return null
}

function preparationStep({ resumes, projects, interviews }: Work): NextStep {
  const states = projects.map(projectState)
  if (states.includes('ready')) {
    return interviews.length === 0
      ? {
          title: 'Take your first interview',
          text: 'Your code is analysed. Choose a practice run to get feedback after every answer, or the real thing.',
          action: { to: '/interviews/new', label: 'Set up interview' },
          done: 2,
        }
      : {
          title: 'Take another interview',
          text: 'Read what your latest report says to improve, then try again.',
          action: { to: '/interviews/new', label: 'Set up interview' },
          done: 4,
        }
  }
  if (states.includes('analysing')) {
    return {
      title: 'Your code is being analysed',
      text: 'This takes a few minutes. You can leave this page.',
      done: 1,
    }
  }
  const [project] = projects
  if (project) return projectStep(projects, project)
  if (resumes.some(({ status }) => status === 'uploaded' || status === 'parsing')) {
    return {
      title: 'Your resume is being read',
      text: 'The projects in it appear here in a moment.',
      done: 0,
    }
  }
  return {
    title: 'Upload your resume',
    text: 'Your projects are read from it. No resume at hand? Add a project by its GitHub link instead.',
    action: { to: '/resume', label: 'Upload resume' },
    done: 0,
  }
}

function projectStep(projects: Project[], first: Project): NextStep {
  const foreign = projects.find((project) => projectState(project) === 'no_own_code')
  const failed = projects.find((project) => projectState(project) === 'failed')
  const waiting = projects.find((project) => projectState(project) === 'to_analyse')
  if (waiting) {
    return {
      title: `Analyse ${waiting.name}`,
      text: 'The interview asks about your own code, so it has to be read first.',
      action: { to: `/projects/${waiting.id}`, label: 'Open project' },
      done: 1,
    }
  }
  if (failed) {
    return {
      title: `The analysis of ${failed.name} failed`,
      text: 'Open the project to see why and to try again.',
      action: { to: `/projects/${failed.id}`, label: 'Open project' },
      done: 1,
    }
  }
  if (foreign) {
    return {
      title: `None of the code in ${foreign.name} matches your commit emails`,
      text: 'An interview is only about code you wrote. Add the email address you commit with, then analyse the project again.',
      action: { to: '/settings', label: 'Add commit email' },
      done: 1,
    }
  }
  return {
    title: 'Add the code of one project',
    text: 'Link the GitHub repository of the project you want to talk about.',
    action:
      projects.length === 1
        ? { to: `/projects/${first.id}`, label: 'Open project' }
        : { to: '/projects', label: 'Open projects' },
    done: 1,
  }
}

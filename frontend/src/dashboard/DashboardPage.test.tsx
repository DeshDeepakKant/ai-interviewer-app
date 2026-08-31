import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { Interview, Project, Resume } from '../api/types'
import { aProject, aRepo, aReport, aResume, anInterview, asCandidateSees, aUser } from '../test/fixtures'
import { mockApi } from '../test/mockApi'
import { renderApp } from '../test/renderApp'
import { nextStep } from './nextStep'

const ready = aProject()
const waiting = aProject({ id: 'project-2', name: 'Parser', repo: aRepo({ status: 'pending' }) })
const unlinked = aProject({ id: 'project-3', name: 'Shop', repo: null })
const done = anInterview({ status: 'done', overall: 2.4, areas_assessed: 1, questions_answered: 5 })

const work = (parts: { resumes?: Resume[]; projects?: Project[]; interviews?: Interview[] }) => ({
  resumes: [],
  projects: [],
  interviews: [],
  ...parts,
})

test.each([
  ['nothing yet', work({}), 'Upload your resume', '/resume', 0],
  ['a resume being read', work({ resumes: [aResume({ status: 'parsing' })] }), 'Your resume is being read', undefined, 0],
  ['a project without code', work({ projects: [unlinked] }), 'Add the code of one project', '/projects/project-3', 1],
  ['several without code', work({ projects: [unlinked, { ...unlinked, id: 'x' }] }), 'Add the code of one project', '/projects', 1],
  ['code to analyse', work({ projects: [unlinked, waiting] }), 'Analyse Parser', '/projects/project-2', 1],
  ['an analysis running', work({ projects: [aProject({ repo: aRepo({ status: 'running' }) }), waiting] }), 'Your code is being analysed', undefined, 1],
  ['a failed analysis', work({ projects: [aProject({ repo: aRepo({ status: 'failed' }) })] }), 'The analysis of Job queue failed', '/projects/project-1', 1],
  ['none of their own code', work({ projects: [aProject({ repo: aRepo({ stats: { authored_share: 0 } }) })] }), 'None of the code in Job queue matches your commit emails', '/settings', 1],
  ['analysed code', work({ projects: [waiting, ready] }), 'Take your first interview', '/interviews/new', 2],
  ['an open interview', work({ projects: [ready], interviews: [anInterview()] }), 'Finish your interview', '/interviews/interview-1', 2],
  ['one not begun', work({ projects: [ready], interviews: [anInterview({ status: 'created' }), done] }), 'Begin your interview', '/interviews/interview-1', 2],
  ['one being scored', work({ projects: [ready], interviews: [anInterview({ status: 'scoring' })] }), 'Your answers are being scored', undefined, 3],
  ['a failed scoring', work({ projects: [ready], interviews: [anInterview({ status: 'failed' })] }), 'Score your last interview again', '/interviews/interview-1', 3],
  ['a report', work({ projects: [ready], interviews: [done] }), 'Take another interview', '/interviews/new', 4],
])('with %s, there is one clear next step', (_, state, title, to, completed) => {
  const step = nextStep(state)
  expect(step.title).toBe(title)
  expect(step.action?.to).toBe(to)
  expect(step.done).toBe(completed)
})

function show({ projects = [ready], interviews = [done] as Interview[] } = {}) {
  mockApi({
    'GET /auth/me': aUser(),
    'GET /resumes': [aResume()],
    'GET /projects': projects,
    'GET /interviews': interviews,
    'GET /interviews/interview-1/report': asCandidateSees(aReport()),
  })
  return renderApp('/')
}

test('a candidate lands on the dashboard, with the steps and one main action', async () => {
  show({ interviews: [] })
  expect(await screen.findByRole('heading', { name: 'Take your first interview' })).toBeVisible()
  expect(screen.getByTestId('path')).toHaveTextContent('/dashboard')
  expect(screen.getByRole('link', { name: 'Set up interview' })).toHaveAttribute('href', '/interviews/new')
  const steps = within(screen.getByRole('list', { name: 'From your resume to your report' }))
  expect(steps.getByText('Take the interview').closest('li')).toHaveAttribute('aria-current', 'step')
  expect(steps.getByText('1 of 1 analysed')).toBeVisible()
  expect(screen.getByText('No interviews yet')).toBeVisible()
})

test('shows the last result and what to work on', async () => {
  show()
  const latest = within(await screen.findByRole('region', { name: 'Latest report' }))
  expect(await latest.findByText('Say when the retries stop')).toBeVisible()
  expect(latest.getByText('Code understanding').parentElement).toHaveTextContent('3 of 4')
  expect(latest.getByText('Debugging and testing').parentElement).toHaveTextContent('Not asked')
  expect(latest.getByRole('link', { name: 'Open report' })).toHaveAttribute('href', '/interviews/interview-1/report')
  const recent = within(screen.getByRole('region', { name: 'Recent interviews' }))
  expect(recent.getByRole('listitem')).toHaveTextContent('2.4 of 4')
})

test('an interview without a score says so, and keeps its report', async () => {
  show({ interviews: [{ ...done, overall: null }] })
  const recent = within(await screen.findByRole('region', { name: 'Recent interviews' }))
  expect(recent.getByText('No score')).toBeVisible()
  expect(screen.getByText('No scored interview yet')).toBeVisible()
})

test('a newer interview without an answer does not hide the last score', async () => {
  const empty = anInterview({ id: 'interview-2', status: 'done', overall: null, areas_assessed: 0 })
  show({ interviews: [empty, done] })
  const latest = within(await screen.findByRole('region', { name: 'Latest report with a score' }))
  expect(await latest.findByRole('link', { name: 'Open report' })).toHaveAttribute('href', '/interviews/interview-1/report')
  expect(screen.queryByText('No scored interview yet')).toBeNull()
  expect(screen.getByText('of 5, in that report')).toBeVisible()
})

test('says when something could not be loaded', async () => {
  mockApi({
    'GET /auth/me': aUser(),
    'GET /resumes': [],
    'GET /projects': () => Response.json({ detail: 'The database is away' }, { status: 503 }),
    'GET /interviews': [],
  })
  renderApp('/dashboard')
  expect(await screen.findByText('The database is away')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible()
})

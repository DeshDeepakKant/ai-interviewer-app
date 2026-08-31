import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { Link, Navigate, Route, Routes, useOutletContext } from 'react-router'
import { getSessionState, onUserSwitched, subscribe } from './api/session'
import type { User } from './api/types'
import { AuthPage } from './auth/AuthPage'
import { RequireRole, RequireSession, SignedOutOnly } from './auth/guards'
import { homeFor, isCandidate, isReviewer } from './auth/useSession'
import { linkClass } from './components/Button'
import { Layout, Workspace } from './components/Layout'
import { PageHeader } from './components/Section'
import { DashboardPage } from './dashboard/DashboardPage'
import { InterviewPage } from './interview/InterviewPage'
import { InterviewsPage } from './interviews/InterviewsPage'
import { NewInterviewPage } from './interviews/NewInterviewPage'
import { ProjectPage } from './projects/ProjectPage'
import { ProjectsPage } from './projects/ProjectsPage'
import { ReportPage } from './report/ReportPage'
import { ResumePage } from './resume/ResumePage'
import { ReviewPage } from './review/ReviewPage'
import { SettingsPage } from './settings/SettingsPage'

export function App() {
  useClearCacheBetweenUsers()
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route element={<SignedOutOnly />}>
          <Route path="login" element={<AuthPage mode="login" />} />
          <Route path="register" element={<AuthPage mode="register" />} />
        </Route>
        <Route element={<RequireSession />}>
          <Route index element={<Home />} />
          {/* An interview has the whole screen, without the navigation */}
          <Route element={<RequireRole allow={isCandidate} />}>
            <Route path="interviews/:interviewId" element={<InterviewPage />} />
          </Route>
          <Route element={<Workspace />}>
            <Route element={<RequireRole allow={isCandidate} />}>
              <Route path="dashboard" element={<DashboardPage />} />
              <Route path="projects" element={<ProjectsPage />} />
              <Route path="projects/:projectId" element={<ProjectPage />} />
              <Route path="resume" element={<ResumePage />} />
              <Route path="interviews" element={<InterviewsPage />} />
              <Route path="interviews/new" element={<NewInterviewPage />} />
            </Route>
            <Route path="interviews/:interviewId/report" element={<ReportPage />} />
            <Route path="settings" element={<SettingsPage />} />
            <Route element={<RequireRole allow={isReviewer} />}>
              <Route path="review" element={<ReviewPage />} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Route>
        </Route>
      </Route>
    </Routes>
  )
}

function Home() {
  return <Navigate to={homeFor(useOutletContext<User>())} replace />
}

function NotFound() {
  return (
    <PageHeader title="There is no page here">
      Check the address, or{' '}
      <Link to="/" className={linkClass}>
        go to the start page
      </Link>
      .
    </PageHeader>
  )
}

/** One person's data must not stay in memory for the next one on the same browser. */
function useClearCacheBetweenUsers() {
  const queryClient = useQueryClient()
  useEffect(() => {
    const stopWatchingSession = subscribe(() => {
      if (getSessionState() === 'active') return
      queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== 'config' })
    })
    const stopWatchingUser = onUserSwitched(() => void queryClient.resetQueries())
    return () => {
      stopWatchingSession()
      stopWatchingUser()
    }
  }, [queryClient])
}

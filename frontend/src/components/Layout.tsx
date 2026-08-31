import { useQuery } from '@tanstack/react-query'
import {
  ClipboardCheck,
  FileText,
  FolderGit2,
  LayoutDashboard,
  LogOut,
  MessagesSquare,
  Settings,
  type LucideIcon,
} from 'lucide-react'
import { useEffect, useRef } from 'react'
import { Link, NavLink, Outlet, useLocation, useOutletContext } from 'react-router'
import { configQuery } from '../api/queries'
import { signOut } from '../api/session'
import type { User } from '../api/types'
import { isCandidate, isReviewer } from '../auth/useSession'
import { useFollowResumes } from '../resume/useFollowResumes'
import { Mark } from './Mark'

interface Destination {
  to: string
  label: string
  icon: LucideIcon
  allow: (user: User) => boolean
}

const DESTINATIONS: Destination[] = [
  { to: '/review', label: 'Reviews', icon: ClipboardCheck, allow: isReviewer },
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, allow: isCandidate },
  { to: '/interviews', label: 'Interviews', icon: MessagesSquare, allow: isCandidate },
  { to: '/projects', label: 'Projects', icon: FolderGit2, allow: isCandidate },
  { to: '/resume', label: 'Resume', icon: FileText, allow: isCandidate },
  { to: '/settings', label: 'Settings', icon: Settings, allow: () => true },
]

const navClass = ({ isActive }: { isActive: boolean }) =>
  `flex items-center gap-2.5 rounded-control px-3 py-2 font-[550] whitespace-nowrap ${
    isActive ? 'bg-pen-wash text-pen' : 'text-muted hover:bg-raised hover:text-ink'
  }`

/** Around every page: moves the focus when the page changes, and says when answers are canned. */
export function Layout() {
  const main = useFocusOnNavigation()
  return (
    <div className="min-h-dvh">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:z-30 focus:m-2 focus:rounded-control focus:bg-sheet focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <DemoNotice />
      <main id="main" ref={main} tabIndex={-1}>
        <Outlet />
      </main>
    </div>
  )
}

/** The signed-in workspace: navigation at the side, or on top where the screen is narrow. */
export function Workspace() {
  const user = useOutletContext<User>()
  useFollowResumes()
  const destinations = DESTINATIONS.filter(({ allow }) => allow(user))
  return (
    <div className="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <div className="no-print border-b border-rule bg-sheet lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:border-r lg:border-b-0 lg:p-3">
        <div className="flex items-center justify-between gap-4 px-4 pt-3 lg:px-2 lg:pt-2 lg:pb-5">
          <Brand />
          <button
            type="button"
            onClick={signOut}
            className="flex cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-sm font-[550] text-muted hover:text-ink lg:hidden"
          >
            <LogOut aria-hidden="true" className="size-4" />
            Sign out
          </button>
        </div>
        <nav aria-label="Main" className="overflow-x-auto px-2 py-2 [scrollbar-width:none] lg:flex-1 lg:p-0">
          <ul className="flex gap-1 lg:flex-col">
            {destinations.map(({ to, label, icon: Icon }) => (
              <li key={to}>
                <NavLink to={to} className={navClass}>
                  <Icon aria-hidden="true" className="size-4.5 shrink-0" />
                  {label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="hidden border-t border-rule px-2 pt-3 lg:block">
          <p className="truncate text-sm font-[550]" title={user.email}>
            {user.email}
          </p>
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted">{ROLE_LABELS[user.role]}</p>
            <button
              type="button"
              onClick={signOut}
              className="-mr-2 flex cursor-pointer items-center gap-1.5 rounded-control px-2 py-1.5 text-sm font-[550] text-muted hover:bg-raised hover:text-ink"
            >
              <LogOut aria-hidden="true" className="size-4" />
              Sign out
            </button>
          </div>
        </div>
      </div>
      <div className="min-w-0 px-4 pt-6 pb-16 sm:px-8 lg:pt-8 print:p-0">
        <div className="mx-auto max-w-[80rem]">
          <Outlet context={user} />
        </div>
      </div>
    </div>
  )
}

const ROLE_LABELS: Record<User['role'], string> = {
  candidate: 'Candidate',
  reviewer: 'Reviewer',
  admin: 'Admin',
}

export function Brand() {
  return (
    <Link to="/" className="flex items-center gap-2.5 rounded-control text-base font-[650] tracking-tight">
      <Mark />
      AI Interviewer
    </Link>
  )
}

function DemoNotice() {
  const { data } = useQuery(configQuery)
  if (!data?.demo_mode) return null
  return (
    <p className="no-print bg-caution-wash px-4 py-2 text-center text-sm text-caution">
      <strong>Demo mode: canned AI answers.</strong> Questions, feedback and scores on this server
      are written in advance, not generated by a model.
    </p>
  )
}

/** Moves focus to the new page, so a screen reader does not stay on a link that is gone. */
function useFocusOnNavigation() {
  const { pathname } = useLocation()
  const main = useRef<HTMLElement>(null)
  const previous = useRef(pathname)
  useEffect(() => {
    if (previous.current === pathname) return
    previous.current = pathname
    window.scrollTo(0, 0)
    main.current?.focus({ preventScroll: true })
  }, [pathname])
  return main
}

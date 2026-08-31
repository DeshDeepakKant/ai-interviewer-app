import { useMutation, useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router'
import { publicApi } from '../api/client'
import { configQuery } from '../api/queries'
import { startSession } from '../api/session'
import { Button, linkClass } from '../components/Button'
import { ErrorText, Notice } from '../components/Feedback'
import { Field } from '../components/Field'
import { Brand } from '../components/Layout'
import type { LoginState } from './guards'
import { PasswordField } from './PasswordField'

const MIN_PASSWORD = 10
const MAX_PASSWORD = 128

const COPY = {
  login: {
    title: 'Sign in',
    submit: 'Sign in',
    other: 'New here?',
    otherLink: 'Create an account',
    otherPath: '/register',
  },
  register: {
    title: 'Create an account',
    submit: 'Create account',
    other: 'Already have an account?',
    otherLink: 'Sign in',
    otherPath: '/login',
  },
}

/** Sample code for the example question. The selected lines are the ones it asks about. */
const EXAMPLE = {
  path: 'worker/jobs.py',
  firstLine: 112,
  selected: [115, 116],
  code: [
    'async def run(job: Job) -> None:',
    '    checkout = await clone(job.repo)',
    '    report = await analyse(checkout)',
    '    await mark_done(job, report)',
    '    await checkout.delete()',
  ],
}

export function AuthPage({ mode }: { mode: keyof typeof COPY }) {
  const copy = COPY[mode]
  const { expired, from } = (useLocation().state ?? {}) as LoginState
  return (
    <div className="grid lg:min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
      <title>{`${copy.title} · AI Interviewer`}</title>
      <section aria-labelledby="auth-title" className="flex flex-col bg-sheet px-5 py-6 sm:px-10">
        <Brand />
        <div className="mx-auto my-auto w-full max-w-[24rem] py-10">
          <h1 id="auth-title" className="text-2xl leading-tight">
            {copy.title}
          </h1>
          <p className="mt-1.5 text-muted">
            {copy.other}{' '}
            <Link to={copy.otherPath} state={{ from }} className={linkClass}>
              {copy.otherLink}
            </Link>
          </p>
          {expired && (
            <Notice className="mt-5">
              <p role="status">Your session has ended. Sign in to carry on where you left off.</p>
            </Notice>
          )}
          <AuthForm key={mode} mode={mode} />
        </div>
      </section>
      <Pitch />
    </div>
  )
}

/** What this is, shown with a real question rather than described. */
function Pitch() {
  return (
    <section
      aria-labelledby="pitch"
      className="flex flex-col justify-center border-t border-rule px-5 py-10 sm:px-10 lg:border-t-0 lg:border-l lg:px-14 xl:px-20"
    >
      <div className="mx-auto w-full max-w-[38rem]">
        <h2 id="pitch" className="text-2xl leading-tight">
          An interview about the code you wrote
        </h2>
        <p className="mt-2 text-muted">
          It reads your repositories, asks about specific lines, and gives the evidence for every
          score.
        </p>
        <figure className="arrives sheet mt-7 overflow-hidden">
          <figcaption className="border-b border-rule px-(--pad) py-2.5 text-sm text-muted">
            An example question, about the selected lines of{' '}
            <code className="font-mono text-[0.8125rem] text-ink">{EXAMPLE.path}</code>
          </figcaption>
          <ol className="overflow-x-auto py-3">
            {EXAMPLE.code.map((line, index) => {
              const number = EXAMPLE.firstLine + index
              const selected = EXAMPLE.selected.includes(number)
              return (
                <li
                  key={number}
                  className={`code-line grid-cols-[2.25rem_minmax(0,1fr)] pl-1 sm:grid-cols-[3.25rem_minmax(0,1fr)] sm:pl-4 ${selected ? 'selected' : 'text-muted'}`}>
                  <span aria-hidden="true" className="pr-3 text-right select-none sm:pr-4">
                    {number}
                  </span>
                  <code>{line}</code>
                </li>
              )
            })}
          </ol>
          <p className="border-t border-rule px-(--pad) py-4 text-[1.0625rem] leading-snug font-[600]">
            This worker marks a job done before it deletes the checkout. What happens if the process
            dies between the two?
          </p>
        </figure>
        <p className="mt-7 font-[600]">The AI recommends. A person decides.</p>
      </div>
    </section>
  )
}

function AuthForm({ mode }: { mode: keyof typeof COPY }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [problems, setProblems] = useState<Problems>({})
  const registering = mode === 'register'

  // On success the session becomes active and the SignedOutOnly guard moves on from this page
  const submit = useMutation({
    mutationFn: async () => {
      const body = { email: email.trim(), password }
      if (registering) await publicApi('post', '/api/v1/auth/register', { body })
      startSession(await publicApi('post', '/api/v1/auth/login', { body }))
    },
  })

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    const found = problemsWith(email.trim(), password, registering)
    setProblems(found)
    if (!found.email && !found.password) submit.mutate()
  }

  return (
    <form noValidate onSubmit={onSubmit} className="mt-6 space-y-5">
      <Field
        label="Email"
        type="email"
        name="email"
        autoComplete="email"
        autoFocus
        required
        error={problems.email}
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
      <PasswordField
        label="Password"
        name="password"
        autoComplete={registering ? 'new-password' : 'current-password'}
        required
        maxLength={MAX_PASSWORD}
        hint={registering ? `${MIN_PASSWORD} to ${MAX_PASSWORD} characters` : undefined}
        error={problems.password}
        value={password}
        onChange={(event) => setPassword(event.target.value)}
      />
      {registering && <DataNotice />}
      <ErrorText error={submit.error} />
      <Button type="submit" variant="primary" className="w-full" busy={submit.isPending}>
        {COPY[mode].submit}
      </Button>
    </form>
  )
}

interface Problems {
  email?: string
  password?: string
}

/** The server has the last word on both; this only saves a round trip. */
function problemsWith(email: string, password: string, registering: boolean): Problems {
  const found: Problems = {}
  if (!/^\S+@\S+$/.test(email)) found.email = 'Enter your email address, like name@example.com.'
  if (!password) found.password = 'Enter your password.'
  if (registering && password.length < MIN_PASSWORD) {
    found.password = `Use at least ${MIN_PASSWORD} characters.`
  }
  return found
}

const list = new Intl.ListFormat('en-GB')

/** Says who else gets the candidate's data, before there is any. */
function DataNotice() {
  const services = useQuery(configQuery).data?.data_sent_to ?? []
  if (services.length === 0) return null
  return (
    <p className="text-sm text-muted">
      By creating an account you agree that AI services from {list.format(services)} process your
      resume, the code you link and your answers.
    </p>
  )
}

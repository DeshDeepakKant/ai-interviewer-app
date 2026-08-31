import { useMutation, useQuery } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Link, useLocation } from 'react-router'
import { publicApi } from '../api/client'
import { configQuery } from '../api/queries'
import { startSession } from '../api/session'
import { Button, linkClass } from '../components/Button'
import { ErrorText, Notice } from '../components/Feedback'
import { Field } from '../components/Field'
import type { LoginState } from './guards'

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
    <div className="grid gap-x-10 gap-y-8 pt-8 lg:min-h-[min(42rem,calc(100dvh-7rem))] lg:grid-cols-[minmax(0,1fr)_25rem] lg:grid-rows-[1fr_auto]">
      <title>{`${copy.title} · AI Interviewer`}</title>
      <section aria-labelledby="pitch" className="px-1 sm:px-2 lg:pt-6">
        <h2
          id="pitch"
          className="max-w-[12em] text-[2.5rem] leading-[1.02] tracking-[-0.03em] sm:text-6xl xl:text-[4.25rem]"
        >
          An interview about the code you wrote.
        </h2>
        <p className="mt-5 max-w-[34em] text-lg text-muted">
          It reads your repositories, asks about specific lines, and writes a report with the
          evidence for every score.
        </p>
      </section>

      <section
        aria-labelledby="auth-title"
        className="act flex flex-col p-(--pad) lg:col-start-2 lg:row-span-2 lg:row-start-1"
      >
        <h1 id="auth-title" className="text-2xl">
          {copy.title}
        </h1>
        {expired && (
          <Notice className="mt-4">
            <p role="status">Your session has ended. Sign in to carry on where you left off.</p>
          </Notice>
        )}
        <AuthForm key={mode} mode={mode} />
        <p className="mt-6 text-muted">
          {copy.other}{' '}
          <Link to={copy.otherPath} state={{ from }} className={linkClass}>
            {copy.otherLink}
          </Link>
        </p>
        <p className="mt-auto hidden pt-10 text-2xl leading-tight font-[600] [font-stretch:112%] lg:block">
          The AI recommends.
          <br />A person decides.
        </p>
      </section>

      <figure className="arrives sheet self-end py-5 sm:py-6">
        <figcaption className="flex flex-wrap justify-between gap-x-6 px-(--pad) text-sm text-muted">
          What a question looks like
          <code className="font-mono text-[0.8125rem]">{EXAMPLE.path}</code>
        </figcaption>
        <ol className="mt-3">
          {EXAMPLE.code.map((line, index) => {
            const number = EXAMPLE.firstLine + index
            const selected = EXAMPLE.selected.includes(number)
            return (
              <li key={number} className={`code-line ${selected ? 'selected' : 'text-muted'}`}>
                <span aria-hidden="true" className="pr-4 text-right opacity-70 select-none">
                  {number}
                </span>
                <code>{line}</code>
              </li>
            )
          })}
        </ol>
        <p className="mt-5 max-w-[38em] px-(--pad) text-lg leading-snug font-[550] sm:text-xl">
          This worker marks a job done before it deletes the checkout. What happens if the process
          dies between the two?
        </p>
      </figure>
    </div>
  )
}

function AuthForm({ mode }: { mode: keyof typeof COPY }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [passwordError, setPasswordError] = useState<string | null>(null)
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
    const tooShort = registering && password.length < MIN_PASSWORD
    setPasswordError(tooShort ? `Use at least ${MIN_PASSWORD} characters.` : null)
    if (!tooShort) submit.mutate()
  }

  return (
    <form onSubmit={onSubmit} className="mt-6 space-y-5">
      <Field
        label="Email"
        type="email"
        name="email"
        autoComplete="email"
        required
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />
      <Field
        label="Password"
        type="password"
        name="password"
        autoComplete={registering ? 'new-password' : 'current-password'}
        required
        maxLength={MAX_PASSWORD}
        hint={registering ? `${MIN_PASSWORD} to ${MAX_PASSWORD} characters` : undefined}
        error={passwordError}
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

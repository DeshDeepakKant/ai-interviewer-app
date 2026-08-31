import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { api } from '../api/client'
import { meQuery } from '../api/queries'
import type { User } from '../api/types'
import { Button } from '../components/Button'
import { ErrorText } from '../components/Feedback'
import { Field } from '../components/Field'

const MAX_EMAILS = 10

export function GitEmails({ user }: { user: User }) {
  const { git_emails: emails } = user
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  const save = useMutation({
    mutationFn: (git_emails: string[]) =>
      api('patch', '/api/v1/auth/me', { body: { git_emails } }),
    onSuccess: (updated) => queryClient.setQueryData(meQuery.queryKey, updated),
  })

  const add = (event: FormEvent) => {
    event.preventDefault()
    const email = draft.trim().toLowerCase()
    if (!email || save.isPending) return
    if (emails.includes(email)) {
      setProblem('That email is already in the list.')
      return
    }
    save.mutate([...emails, email], { onSuccess: () => setDraft('') })
  }

  return (
    <div>
      {emails.length === 0 ? (
        <p>
          None added, so <span className="font-[550]">{user.email}</span> is used. Once you add one,
          only the emails in this list count.
        </p>
      ) : (
        <ul aria-label="Commit emails" className="divide-y divide-rule border-y border-rule">
          {emails.map((email) => (
            <li key={email} className="flex items-center justify-between gap-3 py-1.5">
              <span className="min-w-0">{email}</span>
              <Button
                variant="quiet"
                size="sm"
                busy={save.isPending}
                className="-mr-3 shrink-0"
                aria-label={`Remove ${email}`}
                onClick={() => save.mutate(emails.filter((other) => other !== email))}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      {emails.length < MAX_EMAILS ? (
        <form onSubmit={add} className="mt-5 flex flex-wrap items-end gap-3">
          <Field
            className="min-w-0 grow basis-64"
            label="Add an email"
            hint={
              <>
                <code className="font-mono text-[0.8125rem]">git config user.email</code> prints the
                one you commit with.
              </>
            }
            type="email"
            value={draft}
            error={problem}
            onChange={(event) => {
              setDraft(event.target.value)
              setProblem(null)
            }}
          />
          <Button type="submit" busy={save.isPending}>
            Add email
          </Button>
        </form>
      ) : (
        <p className="mt-4 text-sm text-muted">
          This is the most you can have. Remove one to add another.
        </p>
      )}
      <ErrorText error={save.error} />
    </div>
  )
}

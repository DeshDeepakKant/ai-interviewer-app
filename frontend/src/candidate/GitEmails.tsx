import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useOutletContext } from 'react-router'
import { api } from '../api/client'
import { meQuery } from '../api/queries'
import type { User } from '../api/types'
import { Button, linkClass } from '../components/Button'
import { ErrorText } from '../components/Feedback'
import { Field } from '../components/Field'

const MAX_EMAILS = 10

export function GitEmails() {
  const { git_emails: emails } = useOutletContext<User>()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState('')

  const save = useMutation({
    mutationFn: (git_emails: string[]) =>
      api('patch', '/api/v1/auth/me', { body: { git_emails } }),
    onSuccess: (user) => queryClient.setQueryData(meQuery.queryKey, user),
  })

  const add = (event: FormEvent) => {
    event.preventDefault()
    const email = draft.trim().toLowerCase()
    if (!email || save.isPending) return
    save.mutate([...emails, email], { onSuccess: () => setDraft('') })
  }

  return (
    <div>
      {emails.length === 0 ? (
        <p className="text-sm text-muted">
          None yet. Without one, the analysis cannot tell your code from other people’s.
        </p>
      ) : (
        <ul className="space-y-2" aria-label="Commit emails">
          {emails.map((email) => (
            <li
              key={email}
              className="flex items-baseline justify-between gap-3 rounded-inset bg-sheet px-3.5 py-2.5 text-sm"
            >
              <span className="min-w-0">{email}</span>
              <button
                type="button"
                className={`shrink-0 whitespace-nowrap ${linkClass}`}
                aria-label={`Remove ${email}`}
                onClick={() => save.mutate(emails.filter((other) => other !== email))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {emails.length < MAX_EMAILS && (
        <form onSubmit={add} className="mt-4 space-y-2">
          <Field
            label="Add an email"
            hint={
              <>
                <code className="font-mono text-[0.8125rem]">git config user.email</code> prints the one
                you use. Run an analysis again after changing this list.
              </>
            }
            type="email"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <Button type="submit" className="w-full" busy={save.isPending}>
            Add email
          </Button>
        </form>
      )}
      <ErrorText error={save.error} />
    </div>
  )
}

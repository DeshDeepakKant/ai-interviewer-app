import { useMutation } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { Button } from '../components/Button'
import { ErrorText } from '../components/Feedback'
import { Field } from '../components/Field'

interface RepositoryFormProps {
  hint: string
  initialUrl?: string
  submit: string
  /** Off where the page has a more important button. */
  primary?: boolean
  onSubmit: (url: string) => Promise<unknown>
  /** Set when the form was opened by a button, which it can go back to. */
  onCancel?: () => void
}

export function RepositoryForm({
  hint,
  initialUrl = '',
  submit,
  primary = true,
  onSubmit,
  onCancel,
}: RepositoryFormProps) {
  const [url, setUrl] = useState(initialUrl)
  const save = useMutation({ mutationFn: onSubmit })
  const send = (event: FormEvent) => {
    event.preventDefault()
    if (!save.isPending) save.mutate(url.trim())
  }
  return (
    <form onSubmit={send} className="max-w-prose">
      <Field
        label="GitHub URL"
        hint={hint}
        type="url"
        required
        autoFocus={onCancel !== undefined}
        maxLength={300}
        placeholder="https://github.com/you/project"
        value={url}
        onChange={(event) => setUrl(event.target.value)}
      />
      <ErrorText error={save.error} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="submit" variant={primary ? 'primary' : 'secondary'} busy={save.isPending}>
          {submit}
        </Button>
        {onCancel && <Button onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  )
}

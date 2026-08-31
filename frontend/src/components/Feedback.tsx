import { CircleAlert, LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { messageFor } from '../api/errors'
import { Button } from './Button'

/** Something is happening. The caller decides whether to announce it. */
export function Working({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <p className={`flex items-start gap-2 text-muted ${className}`}>
      <LoaderCircle aria-hidden="true" className="mt-[0.2em] size-[1.1em] shrink-0 animate-spin" />
      <span>{children}…</span>
    </p>
  )
}

export function Loading({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="py-6">
      <Working>{children}</Working>
    </div>
  )
}

export function ErrorText({ error }: { error: unknown }) {
  if (!error) return null
  return (
    <div
      role="alert"
      className="mt-3 flex items-start gap-2.5 rounded-control bg-danger-wash px-3.5 py-2.5 text-danger"
    >
      <CircleAlert aria-hidden="true" className="mt-1 size-4 shrink-0" />
      <p className="min-w-0">{typeof error === 'string' ? error : messageFor(error)}</p>
    </div>
  )
}

export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div className="pb-2">
      <ErrorText error={error} />
      <Button className="mt-3" onClick={onRetry}>
        Try again
      </Button>
    </div>
  )
}

const TONES = {
  plain: 'bg-raised text-ink',
  caution: 'bg-caution-wash text-caution',
}

export function Notice({
  tone = 'plain',
  className = '',
  children,
}: {
  tone?: keyof typeof TONES
  className?: string
  children: ReactNode
}) {
  return (
    <div className={`rounded-inset px-4 py-3 ${TONES[tone]} ${className}`}>{children}</div>
  )
}

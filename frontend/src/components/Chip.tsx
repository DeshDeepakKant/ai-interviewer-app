import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

const TONES = {
  plain: 'bg-soft text-ink',
  /** Done by a person. */
  person: 'bg-pen-wash text-pen',
  /** Waiting for the reader. */
  yours: 'bg-press text-on-press',
  evidence: 'bg-select text-select-ink',
  caution: 'bg-caution-wash text-caution',
  danger: 'bg-danger-wash text-danger',
}

/** A short state, such as "In progress". */
export function Chip({
  tone = 'plain',
  icon: Icon,
  children,
}: {
  tone?: keyof typeof TONES
  icon?: LucideIcon
  children: ReactNode
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-chip px-2 py-0.5 text-sm font-[550] ${TONES[tone]}`}
    >
      {Icon && <Icon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2.5} />}
      {children}
    </span>
  )
}

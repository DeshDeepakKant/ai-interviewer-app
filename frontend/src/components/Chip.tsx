import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

const TONES = {
  plain: 'bg-raised text-ink ring-1 ring-rule ring-inset', // the ring shows it outside a panel too
  /** Done by a person, or waiting for one. */
  person: 'bg-pen-wash text-pen',
  evidence: 'bg-select text-select-ink',
  caution: 'bg-caution-wash text-caution',
  danger: 'bg-danger-wash text-danger',
}

export type ChipTone = keyof typeof TONES

/** A short state, such as "In progress". */
export function Chip({
  tone = 'plain',
  icon: Icon,
  children,
}: {
  tone?: ChipTone
  icon?: LucideIcon
  children: ReactNode
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-chip px-2 py-0.5 text-[0.8125rem] font-[550] whitespace-nowrap ${TONES[tone]}`}
    >
      {Icon && <Icon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2.5} />}
      {children}
    </span>
  )
}

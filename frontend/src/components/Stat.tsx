import type { ReactNode } from 'react'

/** One figure with its name. Put several in a <StatRow>. */
export function Stat({
  label,
  value,
  note,
}: {
  label: string
  value: ReactNode
  note?: ReactNode
}) {
  return (
    <div className="min-w-0 bg-sheet px-(--pad) py-4">
      <dt className="text-sm text-muted">{label}</dt>
      <dd>
        <span className="mt-0.5 block text-2xl leading-tight font-[620]">{value}</span>
        {note && <span className="mt-0.5 block text-sm text-muted">{note}</span>}
      </dd>
    </div>
  )
}

export function StatRow({ children }: { children: ReactNode }) {
  return (
    <dl className="sheet grid grid-cols-2 gap-px overflow-hidden bg-rule lg:auto-cols-fr lg:grid-flow-col lg:grid-cols-none">
      {children}
    </dl>
  )
}

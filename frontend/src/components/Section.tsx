import { ChevronLeft } from 'lucide-react'
import { useId, type ReactNode } from 'react'
import { Link } from 'react-router'

/** A titled panel. `actions` sit beside the title; `flush` lets a table or list reach the edges. */
export function Section({
  title,
  note,
  actions,
  flush = false,
  id: anchor,
  className = '',
  children,
}: {
  title: string
  note?: ReactNode
  actions?: ReactNode
  flush?: boolean
  id?: string
  className?: string
  children: ReactNode
}) {
  const id = useId()
  return (
    <section id={anchor} aria-labelledby={id} className={`sheet scroll-mt-6 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 px-(--pad) pt-(--pad)">
        <div className="min-w-0">
          <h2 id={id} className="text-[1.0625rem] leading-snug">
            {title}
          </h2>
          {note && <div className="mt-1 max-w-prose text-sm text-muted">{note}</div>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
      <div className={`min-w-0 pt-4 ${flush ? 'pb-1' : 'px-(--pad) pb-(--pad)'}`}>{children}</div>
    </section>
  )
}

/** The top of every page: where it leads back to, its name, and its main action. */
export function PageHeader({
  title,
  documentTitle = title,
  back,
  actions,
  children,
}: {
  title: string
  documentTitle?: string
  back?: { to: string; label: string }
  actions?: ReactNode
  /** One line about the page, or its details. */
  children?: ReactNode
}) {
  return (
    <header className="pb-6">
      <title>{`${documentTitle} · AI Interviewer`}</title>
      {back && (
        <Link
          to={back.to}
          className="no-print -ml-1 mb-2 inline-flex items-center gap-1 rounded-chip px-1 text-sm font-[550] text-muted hover:text-ink"
        >
          <ChevronLeft aria-hidden="true" className="size-4" />
          {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-2xl leading-tight">{title}</h1>
          {children && <div className="mt-1.5 max-w-prose text-muted">{children}</div>}
        </div>
        {actions && <div className="no-print flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  )
}

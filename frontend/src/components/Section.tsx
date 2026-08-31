import { useId, type ReactNode } from 'react'

const SURFACES = {
  /** What was read or written down. */
  sheet: 'sheet p-(--pad)',
  /** The one place on a page where the reader does something. */
  act: 'act p-5 sm:p-7',
  /** Settings and small print, straight on the page. */
  ground: 'px-1 sm:px-2',
}

export function Section({
  title,
  note,
  on = 'sheet',
  className = '',
  children,
}: {
  title: string
  note?: ReactNode
  on?: keyof typeof SURFACES
  className?: string
  children: ReactNode
}) {
  const id = useId()
  return (
    <section aria-labelledby={id} className={`${SURFACES[on]} ${className}`}>
      <h2 id={id} className={on === 'ground' ? 'text-xl leading-snug' : 'text-2xl leading-tight'}>
        {title}
      </h2>
      {note && <div className="mt-1 max-w-prose text-sm text-muted">{note}</div>}
      <div className="mt-5 min-w-0">{children}</div>
    </section>
  )
}

export function PageHeader({
  title,
  documentTitle = title,
  children,
}: {
  title: string
  documentTitle?: string
  children?: ReactNode
}) {
  return (
    <header className="px-1 pt-8 pb-7 sm:px-2 md:pt-10">
      <title>{`${documentTitle} · AI Interviewer`}</title>
      <h1 className="text-3xl leading-[1.1] md:text-[2.5rem]">{title}</h1>
      {children}
    </header>
  )
}

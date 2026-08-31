import type { ReactNode } from 'react'

/** A checkbox or radio button with room around it. The whole tile can be pressed. */
export function Option({
  title,
  text,
  children,
}: {
  title: ReactNode
  text?: ReactNode
  /** The input. */
  children: ReactNode
}) {
  return (
    <label className="option">
      {children}
      <span className="min-w-0">
        <span className="font-[600]">{title}</span>
        {text && <span className="block text-sm text-muted">{text}</span>}
      </span>
    </label>
  )
}

export const optionInputClass = 'size-4 shrink-0 translate-y-0.5'

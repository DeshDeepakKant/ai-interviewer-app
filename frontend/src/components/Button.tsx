import type { ComponentProps } from 'react'

const VARIANTS = {
  primary: 'bg-press text-on-press hover:bg-press-strong',
  secondary: 'bg-soft text-ink hover:bg-[color-mix(in_srgb,var(--soft)_90%,var(--ink))]',
  danger: 'bg-danger text-on-danger hover:opacity-90',
}

export const buttonClass = (variant: keyof typeof VARIANTS = 'secondary') =>
  `inline-flex min-h-11 items-center justify-center gap-2 rounded-control px-4 py-2 leading-snug font-[550] transition-[background-color,opacity,scale] duration-150 active:scale-[0.98] aria-disabled:cursor-not-allowed aria-disabled:opacity-60 aria-disabled:active:scale-100 ${VARIANTS[variant]}`

interface ButtonProps extends Omit<ComponentProps<'button'>, 'disabled'> {
  variant?: keyof typeof VARIANTS
  /** Blocks clicks but keeps keyboard focus, which `disabled` would drop. */
  busy?: boolean
}

export function Button({
  variant,
  busy = false,
  type = 'button',
  className = '',
  onClick,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      aria-disabled={busy || undefined}
      className={`cursor-pointer ${buttonClass(variant)} ${className}`}
      onClick={(event) => {
        if (busy) event.preventDefault()
        else onClick?.(event)
      }}
    />
  )
}

/** A quiet action in a line of text or a list row. */
export const linkClass =
  'cursor-pointer rounded-chip font-[550] text-pen underline decoration-1 underline-offset-4 hover:text-pen-strong hover:decoration-2'

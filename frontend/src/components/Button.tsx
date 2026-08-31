import type { ComponentProps } from 'react'

const VARIANTS = {
  /** The main thing to do. One per screen. */
  primary: 'bg-press text-on-press hover:bg-press-strong',
  secondary:
    'border border-rule bg-sheet text-ink hover:border-edge hover:bg-raised',
  /** For actions in rows and toolbars, where a border would be noise. */
  quiet: 'text-muted hover:bg-raised hover:text-ink',
  danger: 'bg-danger text-on-danger hover:opacity-90',
}

const SIZES = {
  md: 'min-h-10 px-4 py-2',
  sm: 'min-h-8 px-3 py-1 text-sm',
}

export type ButtonVariant = keyof typeof VARIANTS
export type ButtonSize = keyof typeof SIZES

export const buttonClass = (variant: ButtonVariant = 'secondary', size: ButtonSize = 'md') =>
  `inline-flex items-center justify-center gap-2 rounded-control leading-snug font-[550] whitespace-nowrap transition-[background-color,border-color,opacity] duration-150 aria-disabled:cursor-not-allowed aria-disabled:opacity-60 ${SIZES[size]} ${VARIANTS[variant]}`

interface ButtonProps extends Omit<ComponentProps<'button'>, 'disabled'> {
  variant?: ButtonVariant
  size?: ButtonSize
  /** Blocks clicks but keeps keyboard focus, which `disabled` would drop. */
  busy?: boolean
}

export function Button({
  variant,
  size,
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
      className={`cursor-pointer ${buttonClass(variant, size)} ${className}`}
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

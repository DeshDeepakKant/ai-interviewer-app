import { ChevronDown } from 'lucide-react'
import { useId, type ComponentProps, type ReactNode } from 'react'

export const inputClass =
  'block w-full min-h-11 rounded-control border border-edge bg-field px-3.5 py-2 text-field-ink placeholder:text-field-muted'

interface FieldProps extends ComponentProps<'input'> {
  label: string
  hint?: ReactNode
  error?: string | null
}

export function Field({ label, hint, error, className = '', ...props }: FieldProps) {
  const id = useId()
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ')
  return (
    <div className={className}>
      <label htmlFor={id} className="font-[550]">
        {label}
      </label>
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-muted">
          {hint}
        </p>
      )}
      <input
        {...props}
        id={id}
        className={`${inputClass} mt-1.5`}
        aria-describedby={described || undefined}
        aria-invalid={error ? true : undefined}
      />
      {error && (
        <p
          id={`${id}-error`}
          role="alert"
          className="mt-1.5 rounded-chip bg-danger-wash px-2.5 py-1 text-sm text-danger"
        >
          {error}
        </p>
      )}
    </div>
  )
}

/** A native select. Label it as you would an input. */
export function Select({ className = '', ...props }: ComponentProps<'select'>) {
  return (
    <span className={`relative block ${className}`}>
      <select {...props} className={`${inputClass} appearance-none pr-10`} />
      <ChevronDown
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-field-muted"
      />
    </span>
  )
}

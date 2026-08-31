import { useState, type ComponentProps } from 'react'
import { linkClass } from '../components/Button'
import { Field } from '../components/Field'

/** A password that can be shown, to check what was typed. */
export function PasswordField({ className = '', ...props }: Omit<ComponentProps<typeof Field>, 'type'>) {
  const [shown, setShown] = useState(false)
  return (
    <div className={`relative ${className}`}>
      <Field {...props} type={shown ? 'text' : 'password'} />
      {/* After the field in the tab order, beside its label on the screen */}
      <button
        type="button"
        className={`absolute top-0 right-0 text-sm leading-[1.65rem] ${linkClass}`}
        onClick={() => setShown(!shown)}
      >
        {shown ? 'Hide password' : 'Show password'}
      </button>
    </div>
  )
}

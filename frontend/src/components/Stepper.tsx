import { Check } from 'lucide-react'
import type { ReactNode } from 'react'

export interface Step {
  title: string
  /** What it is for, or what was done. */
  text?: ReactNode
  state: 'done' | 'current' | 'todo'
  action?: ReactNode
}

const WORDS = { done: 'Done', current: 'Now', todo: 'Later' }

/** Steps in order: side by side where there is room, otherwise one under the other. */
export function Stepper({ steps, label }: { steps: Step[]; label: string }) {
  return (
    <ol
      aria-label={label}
      className="grid gap-x-6 gap-y-5 lg:auto-cols-fr lg:grid-flow-col"
    >
      {steps.map((step, index) => (
        <li
          key={step.title}
          aria-current={step.state === 'current' ? 'step' : undefined}
          className="flex gap-3 lg:block"
        >
          <span className="flex items-center gap-3 lg:mb-3">
            <Marker state={step.state} number={index + 1} />
            {index < steps.length - 1 && (
              <span
                aria-hidden="true"
                className={`hidden h-0.5 flex-1 rounded-full lg:block ${step.state === 'done' ? 'bg-select-bar' : 'bg-rule'}`}
              />
            )}
          </span>
          <div className="min-w-0">
            <p className={`font-[600] ${step.state === 'todo' ? 'text-muted' : ''}`}>
              {step.title}
              <span className="sr-only"> ({WORDS[step.state]})</span>
            </p>
            {step.text && <p className="mt-0.5 text-sm text-muted">{step.text}</p>}
            {step.action && <div className="mt-2.5">{step.action}</div>}
          </div>
        </li>
      ))}
    </ol>
  )
}

function Marker({ state, number }: { state: Step['state']; number: number }) {
  const look = {
    done: 'bg-select text-select-ink',
    current: 'bg-press text-on-press',
    todo: 'border border-rule text-muted',
  }[state]
  return (
    <span
      aria-hidden="true"
      className={`grid size-7 shrink-0 place-items-center rounded-full text-sm font-[600] ${look}`}
    >
      {state === 'done' ? <Check className="size-4" strokeWidth={2.75} /> : number}
    </span>
  )
}

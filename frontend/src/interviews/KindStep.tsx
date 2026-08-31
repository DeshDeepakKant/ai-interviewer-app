import type { FormEvent } from 'react'
import type { InterviewMode } from '../api/types'
import { Button } from '../components/Button'
import { Section } from '../components/Section'
import { MODE_LABELS } from '../lib/format'
import { Option, optionInputClass } from './Option'

const LENGTHS_MIN = [10, 15, 20, 30, 45, 60]

/** How many topics are planned: the rule of `topic_count` in the backend's planner.py. */
const topicCount = (minutes: number) => Math.max(5, Math.min(10, Math.floor(minutes / 2.5)))

const MODES: { value: InterviewMode; text: string }[] = [
  {
    value: 'interview',
    text: 'For real. A reviewer reads the report and makes the decision.',
  },
  {
    value: 'practice',
    text: 'After each answer you see what you covered and what you missed.',
  },
]

export function KindStep({
  mode,
  onMode,
  minutes,
  onMinutes,
  recommended,
  onBack,
  onNext,
}: {
  mode: InterviewMode
  onMode: (mode: InterviewMode) => void
  minutes: number
  onMinutes: (minutes: number) => void
  recommended: number
  onBack: () => void
  onNext: () => void
}) {
  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    onNext()
  }
  return (
    <Section title="What kind, and how long?">
      <form onSubmit={onSubmit} className="space-y-6">
        <fieldset>
          <legend className="font-[550]">Kind</legend>
          <div className="mt-2 grid gap-2 md:grid-cols-2">
            {MODES.map(({ value, text }) => (
              <Option key={value} title={MODE_LABELS[value]} text={text}>
                <input
                  type="radio"
                  name="mode"
                  className={optionInputClass}
                  value={value}
                  checked={mode === value}
                  onChange={() => onMode(value)}
                />
              </Option>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="font-[550]">Length</legend>
          <p className="text-sm text-muted">
            A topic is one question and its follow-ups. Longer interviews leave more time for
            each. You can end early.
          </p>
          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {LENGTHS_MIN.map((option) => (
              <Option
                key={option}
                title={`${option} minutes`}
                text={`Up to ${topicCount(option)} topics${option === recommended ? '. Recommended' : ''}`}
              >
                <input
                  type="radio"
                  name="length"
                  className={optionInputClass}
                  value={option}
                  checked={minutes === option}
                  onChange={() => onMinutes(option)}
                />
              </Option>
            ))}
          </div>
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary">
            Continue
          </Button>
          <Button onClick={onBack}>Back</Button>
        </div>
      </form>
    </Section>
  )
}

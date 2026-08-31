import { useState } from 'react'
import { getTheme, setTheme, type Theme } from '../lib/theme'

const OPTIONS: { value: Theme; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

export function Appearance() {
  const [theme, setChosen] = useState(getTheme)
  return (
    <fieldset>
      <legend className="sr-only">Theme</legend>
      <div className="grid gap-2 sm:grid-cols-3">
        {OPTIONS.map(({ value, label }) => (
          <label key={value} className="option">
            <input
              type="radio"
              name="theme"
              value={value}
              checked={theme === value}
              onChange={() => {
                setTheme(value)
                setChosen(value)
              }}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

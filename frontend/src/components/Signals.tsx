import type { Signal } from '../api/types'

export function SignalList({ signals }: { signals: Signal[] }) {
  return (
    <ul className="space-y-3">
      {signals.map((signal, index) => (
        <li key={`${signal.kind}-${index}`}>
          <p className="font-[550]">{signal.title}</p>
          <p className="max-w-prose text-muted">{signal.explanation}</p>
        </li>
      ))}
    </ul>
  )
}

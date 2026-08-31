import { formatScore, MAX_SCORE } from '../lib/score'

/** A score from 1 to 4 as a bar. The number is always written beside it. */
export function ScoreMeter({
  value,
  tone = 'plain',
  className = '',
}: {
  value: number | null
  /** `person` for a reviewer's own score. */
  tone?: 'plain' | 'person'
  className?: string
}) {
  const width = value === null ? 0 : (Math.min(value, MAX_SCORE) / MAX_SCORE) * 100
  return (
    <span
      aria-hidden="true"
      className={`relative block h-2 overflow-hidden rounded-full bg-rule ${className}`}
    >
      <span
        className={`absolute inset-y-0 left-0 rounded-full ${tone === 'person' ? 'bg-pen' : 'bg-ink'}`}
        style={{ width: `${width}%` }}
      />
      {/* Marks between the whole scores */}
      {[1, 2, 3].map((mark) => (
        <span
          key={mark}
          className="absolute inset-y-0 w-0.5 bg-sheet"
          style={{ left: `calc(${(mark / MAX_SCORE) * 100}% - 1px)` }}
        />
      ))}
    </span>
  )
}

/** "2.4 of 4", or "No score". */
export function ScoreText({ value, className = '' }: { value: number | null; className?: string }) {
  if (value === null) return <span className={`text-muted ${className}`}>No score</span>
  return (
    <span className={`whitespace-nowrap tabular-nums ${className}`}>
      <span className="font-[620]">{formatScore(value)}</span>
      <span className="text-muted"> of {MAX_SCORE}</span>
    </span>
  )
}

import type { Repo } from '../api/types'
import { CodeRefList } from '../components/CodeRef'
import type { Exchange } from './state'

type LinkedRepo = Pick<Repo, 'url' | 'commit_sha'> | null

export function Transcript({ exchanges, repo }: { exchanges: Exchange[]; repo: LinkedRepo }) {
  return (
    <ol className="divide-y divide-rule">
      {exchanges.map((exchange) => (
        <li key={exchange.turnId} className="space-y-4 py-7 first:pt-0 last:pb-0">
          <p className="max-w-prose text-lg leading-snug font-[550]">{exchange.question}</p>
          <CodeRefList label="Code cited" values={exchange.citations} repo={repo} />
          {exchange.answer !== null && (
            <div className="answer">
              <p className="text-sm font-[550] text-pen">Your answer</p>
              <p className="whitespace-pre-wrap">{exchange.answer}</p>
            </div>
          )}
          {exchange.feedback && <Feedback feedback={exchange.feedback} />}
        </li>
      ))}
    </ol>
  )
}

export function Feedback({ feedback }: { feedback: NonNullable<Exchange['feedback']> }) {
  const { covered_points: covered, missing_points: missing } = feedback
  return (
    <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
      <PointList title="You covered" points={covered} />
      <PointList title="You could add" points={missing} />
      {covered.length + missing.length === 0 && (
        <p className="text-muted">No specific feedback on this answer.</p>
      )}
    </div>
  )
}

function PointList({ title, points }: { title: string; points: string[] }) {
  if (points.length === 0) return null
  return (
    <div>
      <p className="text-sm font-[550] text-muted">{title}</p>
      <ul className="mt-1 list-disc space-y-1 pl-5 marker:text-muted">
        {points.map((point, index) => (
          <li key={index}>{point}</li>
        ))}
      </ul>
    </div>
  )
}

import type { Repo } from '../api/types'
import { CodeRefList } from '../components/CodeRef'
import type { Exchange, Numbered } from './state'

type LinkedRepo = Pick<Repo, 'url' | 'commit_sha'> | null

export const questionLabel = ({ number, followup, repeated }: Numbered) =>
  repeated ? `Question ${number} again` : followup ? `Follow-up to question ${number}` : `Question ${number}`

export function Transcript({ exchanges, repo }: { exchanges: Numbered[]; repo: LinkedRepo }) {
  return (
    <ol className="divide-y divide-rule">
      {exchanges.map((exchange) => (
        <li key={exchange.turnId} className="space-y-3 py-6 first:pt-0 last:pb-0">
          <div>
            <p className="text-sm text-muted">{questionLabel(exchange)}</p>
            {exchange.remark && <p className="mt-0.5 max-w-prose">{exchange.remark}</p>}
            {!exchange.repeated && (
              <p className="mt-0.5 max-w-prose leading-snug font-[600]">{exchange.question}</p>
            )}
          </div>
          {!exchange.repeated && (
            <CodeRefList label="Code cited" values={exchange.citations} repo={repo} />
          )}
          {exchange.answer !== null && (
            <div className="answer">
              <p className="text-sm font-[550] text-pen">You</p>
              <p className="whitespace-pre-wrap">
                {exchange.answer || 'No answer before the time for this question ran out.'}
              </p>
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

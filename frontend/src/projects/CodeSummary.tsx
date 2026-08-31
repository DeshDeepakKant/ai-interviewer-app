import type { Repo } from '../api/types'
import { Section } from '../components/Section'
import { formatPercent, formatStat, label } from '../lib/format'

// The database does not keep the order the figures were saved in
const STAT_ORDER = ['commits', 'contributors', 'files', 'functions', 'classes']

function statRank(key: string): number {
  const rank = STAT_ORDER.indexOf(key)
  return rank === -1 ? STAT_ORDER.length : rank
}

export function CodeSummary({ repo, stack }: { repo: Repo; stack: string[] }) {
  const { authored_share: authored, chunks_total: total, chunks_indexed: read, ...rest } = repo.stats
  const stats = Object.entries(rest).toSorted(([a], [b]) => statRank(a) - statRank(b))
  const partlyRead = typeof total === 'number' && typeof read === 'number' && read < total
  return (
    <Section title="What the code does">
      {repo.summary && <p className="max-w-prose">{repo.summary}</p>}
      {stack.length > 0 && <p className="mt-2 text-sm text-muted">{stack.join(', ')}</p>}
      <dl className="mt-5 flex flex-wrap gap-x-9 gap-y-4 border-t border-rule pt-4">
        {typeof authored === 'number' && (
          <div className="w-40">
            <dt className="text-sm text-muted">Written by you</dt>
            <dd className="text-lg leading-snug font-[600] tabular-nums">
              {formatPercent(authored)}
            </dd>
            <div aria-hidden="true" className="mt-1 h-1.5 rounded-full bg-rule">
              <div
                className="h-full rounded-full bg-pen"
                style={{ width: formatPercent(authored) }}
              />
            </div>
          </div>
        )}
        {stats.map(([key, value]) => (
          <div key={key}>
            <dt className="text-sm text-muted">{label(key)}</dt>
            <dd className="text-lg leading-snug font-[600] tabular-nums">
              {formatStat(key, value)}
            </dd>
          </div>
        ))}
      </dl>
      {partlyRead && (
        <p className="mt-4 max-w-prose text-sm text-muted">
          This repository is too large to read in full. {formatPercent(read / total)} of its code was
          read, starting with yours.
        </p>
      )}
    </Section>
  )
}

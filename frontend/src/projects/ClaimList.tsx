import { Check } from 'lucide-react'
import type { Claim, Repo } from '../api/types'
import { Chip, type ChipTone } from '../components/Chip'
import { CodeRefList } from '../components/CodeRef'
import { Section } from '../components/Section'
import { claimSummary } from './facts'

const STATUS: Record<Claim['status'], { tone: ChipTone; words: string }> = {
  supported: { tone: 'evidence', words: 'Found in the code' },
  partial: { tone: 'plain', words: 'Partly found' },
  unverified: { tone: 'caution', words: 'Not found in the code' },
}

interface ClaimListProps {
  claims: Claim[]
  repo: Repo | null
  /** Before that, nothing can be said about a claim. */
  analysed: boolean
}

export function ClaimList({ claims, repo, analysed }: ClaimListProps) {
  return (
    <Section
      title="Resume claims"
      note={
        analysed
          ? `${claimSummary(claims)}. You may be asked about any of them.`
          : 'Each one is compared with the code when it is analysed.'
      }
    >
      <ul className="divide-y divide-rule border-t border-rule">
        {claims.map((claim) => (
          <li key={claim.id} className="py-4 last:pb-0">
            <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1.5">
              <p className="min-w-0 max-w-prose flex-1 basis-72">{claim.text}</p>
              {analysed && <ClaimStatus status={claim.status} />}
            </div>
            {analysed && claim.note && (
              <p className="mt-1 max-w-prose text-sm text-muted">{claim.note}</p>
            )}
            {analysed && claim.evidence.length > 0 && (
              <div className="mt-2.5 text-sm">
                <CodeRefList values={claim.evidence} repo={repo} label="Where it is in the code" />
              </div>
            )}
          </li>
        ))}
      </ul>
    </Section>
  )
}

function ClaimStatus({ status }: Pick<Claim, 'status'>) {
  const { tone, words } = STATUS[status]
  return (
    <Chip tone={tone} icon={status === 'supported' ? Check : undefined}>
      {words}
    </Chip>
  )
}

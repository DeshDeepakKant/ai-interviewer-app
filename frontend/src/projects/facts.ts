import type { Claim } from '../api/types'
import { count } from '../lib/format'

/** "2 of 3 claims found in the code, 1 partly". */
export function claimSummary(claims: Claim[]): string {
  const found = claims.filter(({ status }) => status === 'supported').length
  const partly = claims.filter(({ status }) => status === 'partial').length
  const summary = `${found} of ${count(claims.length, 'claim')} found in the code`
  return partly > 0 ? `${summary}, ${partly} partly` : summary
}

/** The last part of a repository URL, used as the project's name. */
export function nameFromUrl(url: string): string {
  const last = url.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop() ?? ''
  return last.replace(/\.git$/, '').slice(0, 200)
}

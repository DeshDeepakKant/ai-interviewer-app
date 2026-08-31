import type { InterviewMode, InterviewStatus } from '../api/types'

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })

export const formatDate = (iso: string) => date.format(new Date(iso))

/** "12 min", or "45 s" when it was shorter than a minute. */
export const formatDuration = (seconds: number) =>
  seconds < 60 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`

/** "1 project", "3 projects". */
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export const formatDateTime = (iso: string) => dateTime.format(new Date(iso))

export const formatPercent = (fraction: number) => `${Math.round(fraction * 100)}%`

export function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds))
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

/** "files_parsed" becomes "Files parsed". */
export function label(key: string): string {
  const words = key.replaceAll('_', ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export function formatStat(key: string, value: number | string): string {
  if (typeof value === 'string') return value
  return /(_share|_ratio)$/.test(key) ? formatPercent(value) : number.format(value)
}

export const MODE_LABELS: Record<InterviewMode, string> = {
  interview: 'Interview',
  practice: 'Practice',
}

export const STATUS_LABELS: Record<InterviewStatus, string> = {
  created: 'Not started',
  active: 'In progress',
  scoring: 'Being scored',
  done: 'Report ready',
  failed: 'Failed',
}

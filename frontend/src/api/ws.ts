/**
 * Messages on `/api/v1/interviews/{id}/ws`. OpenAPI does not describe WebSockets, so this file
 * mirrors the "WebSocket" section of backend/app/api/schemas.py by hand. Change them together.
 */
import type { CodeRef, Difficulty, Dimension } from './types'

export interface AuthMessage {
  type: 'auth'
  token: string
}

export interface AnswerMessage {
  type: 'answer'
  /** The question being answered. The server ignores an answer to any other question. */
  turn_id: string
  text: string
  stt_confidence: number | null
  spoken: boolean
  /** The time for this question is over: go on to the next. Only then may the text be empty. */
  out_of_time?: boolean
}

export interface EndMessage {
  type: 'end'
}

export type ClientMessage = AuthMessage | AnswerMessage | EndMessage

export interface QuestionMessage {
  type: 'question'
  turn_id: string
  text: string
  citations: CodeRef[]
  topic: string
  difficulty: Difficulty
  focus: Dimension | null
  /** Asked about the same lines as the question before it. */
  followup: boolean
  /** What the interviewer says before asking. It may have come ahead as a `remark`. */
  remark: string | null
  /** Seconds meant for this question. */
  time_s: number
}

/** Something the interviewer says while the next question is still being written. */
export interface RemarkMessage {
  type: 'remark'
  text: string
}

export interface StatusMessage {
  type: 'status'
  time_left_s: number
  topics_covered: number
  topics_total: number
}

/** Practice mode only. */
export interface FeedbackMessage {
  type: 'feedback'
  turn_id: string
  covered_points: string[]
  missing_points: string[]
}

export interface EndedMessage {
  type: 'ended'
  report_url: string
  /** The interviewer's closing words. Null if it had ended before. */
  remark: string | null
}

export interface ErrorMessage {
  type: 'error'
  code: string
  message: string
}

export type ServerMessage =
  | QuestionMessage
  | RemarkMessage
  | StatusMessage
  | FeedbackMessage
  | EndedMessage
  | ErrorMessage

export const MAX_ANSWER_LENGTH = 8000

const SERVER_TYPES = new Set<unknown>([
  'question',
  'remark',
  'status',
  'feedback',
  'ended',
  'error',
])

/** Returns null for anything this client does not understand. */
export function parseServerMessage(data: unknown): ServerMessage | null {
  if (typeof data !== 'string') return null
  try {
    const value: unknown = JSON.parse(data)
    if (typeof value !== 'object' || value === null || !('type' in value)) return null
    return SERVER_TYPES.has(value.type) ? (value as ServerMessage) : null
  } catch {
    return null
  }
}

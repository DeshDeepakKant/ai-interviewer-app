/** What the interview page knows, as a pure function of the events it has seen. */
import { isOver } from '../api/queries'
import type { CodeRef, Difficulty, InterviewDetail, Turn } from '../api/types'
import type { FeedbackMessage, QuestionMessage, ServerMessage } from '../api/ws'
import { formatCodeRef } from '../lib/codeRef'
import { isQuickAnswer } from './quickAnswers'

export interface Exchange {
  /** Id of the question's turn. The server may send a question again; this is how we know. */
  turnId: string
  question: string
  topic: string | null
  difficulty: Difficulty | null
  citations: CodeRef[]
  /** Asked about the same lines as the question before it, so it has no number of its own. */
  followup: boolean
  /** What the interviewer said first: a reply to a doubt, or a word before the next question. */
  remark: string | null
  /** The same words as the question before it, whose doubt was answered in the remark. */
  repeated: boolean
  /** Seconds meant for it. Null until the server has said so. */
  timeS: number | null
  /** It came while this page was open, so its remark is new too. */
  live: boolean
  /** Empty when the time for the question ran out. */
  answer: string | null
  feedback: Pick<FeedbackMessage, 'covered_points' | 'missing_points'> | null
}

export interface InterviewState {
  connection: 'connecting' | 'open' | 'waiting-to-retry' | 'refused'
  /** False until the first connection, so that joining does not read as a lost connection. */
  joined: boolean
  ended: boolean
  exchanges: Exchange[]
  /** Text in the answer box. Kept here so that a lost connection cannot lose it. */
  draft: string
  /** Time left when the server last said so, and when that was. */
  clock: { secondsLeft: number; at: number } | null
  topics: { covered: number; total: number } | null
  /** What the interviewer is saying while the next question is on its way, or at the end. */
  remark: string | null
  error: string | null
}

export type InterviewEvent =
  | { type: 'connecting' }
  | { type: 'connected' }
  | { type: 'connection-lost' }
  | { type: 'connection-refused'; message: string }
  | { type: 'loaded'; interview: InterviewDetail; at: number }
  | { type: 'received'; message: ServerMessage; at: number }
  | { type: 'draft-changed'; text: string }
  | { type: 'draft-appended'; text: string }
  /** `keepDraft` when what was sent did not come from the answer box. */
  | { type: 'answered'; turnId: string; text: string; keepDraft?: boolean }
  | { type: 'ended'; remark: string }

export const initialState: InterviewState = {
  connection: 'connecting',
  joined: false,
  ended: false,
  exchanges: [],
  draft: '',
  clock: null,
  topics: null,
  remark: null,
  error: null,
}

/** The question waiting for an answer, if any. */
export function currentExchange({ exchanges }: InterviewState): Exchange | null {
  const last = exchanges.at(-1)
  return last?.answer === null ? last : null
}

export function reduce(state: InterviewState, event: InterviewEvent): InterviewState {
  switch (event.type) {
    case 'connecting':
      return { ...state, connection: 'connecting' }
    case 'connected':
      return { ...state, connection: 'open', joined: true }
    case 'connection-lost':
      return { ...state, connection: 'waiting-to-retry' }
    case 'connection-refused':
      return { ...state, connection: 'refused', error: event.message }
    case 'loaded':
      return load(state, event.interview, event.at)
    case 'received':
      return receive(state, event.message, event.at)
    case 'draft-changed':
      return { ...state, draft: event.text }
    case 'draft-appended':
      return { ...state, draft: appendText(state.draft, event.text) }
    case 'answered':
      return {
        ...state,
        draft: event.keepDraft ? state.draft : '',
        remark: null,
        error: null,
        exchanges: update(state.exchanges, event.turnId, { answer: event.text }),
      }
    case 'ended':
      return { ...state, ended: true, remark: event.remark, error: null }
  }
}

function load(state: InterviewState, interview: InterviewDetail, at: number): InterviewState {
  return {
    ...state,
    ended: state.ended || isOver(interview.status),
    exchanges: merge(state.exchanges, toExchanges(interview.turns)),
    clock: interview.status === 'active' ? { secondsLeft: interview.time_left_s, at } : state.clock,
    topics: { covered: interview.topics_covered, total: interview.topics_total },
  }
}

function receive(state: InterviewState, message: ServerMessage, at: number): InterviewState {
  switch (message.type) {
    case 'question':
      return {
        ...state,
        // A question we already have is the server repeating itself after a reconnect. It knows
        // for sure whether this is a follow-up; the saved transcript does not say.
        exchanges: state.exchanges.some(({ turnId }) => turnId === message.turn_id)
          ? update(state.exchanges, message.turn_id, {
              followup: message.followup,
              timeS: message.time_s,
            })
          : [...state.exchanges, fromQuestion(message, state.exchanges.at(-1))],
        remark: null,
        error: null,
      }
    case 'remark':
      return { ...state, remark: message.text }
    case 'status':
      return {
        ...state,
        clock: { secondsLeft: message.time_left_s, at },
        topics: { covered: message.topics_covered, total: message.topics_total },
      }
    case 'feedback': {
      const { covered_points, missing_points } = message
      // If the id is the answer's rather than the question's, it is about the latest answer
      const turnId = state.exchanges.some((exchange) => exchange.turnId === message.turn_id)
        ? message.turn_id
        : state.exchanges.findLast(({ answer }) => answer !== null)?.turnId
      if (!turnId) return state
      return {
        ...state,
        exchanges: update(state.exchanges, turnId, {
          feedback: { covered_points, missing_points },
        }),
      }
    }
    case 'error':
      return returnAnswer({ ...state, error: message.message })
    case 'ended':
      return { ...state, ended: true, remark: message.remark, error: null }
  }
}

/** Adds text after what is already there, never in place of it. */
export function appendText(draft: string, text: string): string {
  const addition = text.trim()
  if (!addition) return draft
  if (!draft) return addition
  return /\s$/.test(draft) ? draft + addition : `${draft} ${addition}`
}

/** An answer the server could not handle goes back into the box, to be sent again. */
function returnAnswer(state: InterviewState): InterviewState {
  const last = state.exchanges.at(-1)
  if (!last || last.answer === null) return state
  return {
    ...state,
    draft: state.draft || (isQuickAnswer(last.answer) ? '' : last.answer),
    exchanges: update(state.exchanges, last.turnId, { answer: null }),
  }
}

const update = (exchanges: Exchange[], turnId: string, change: Partial<Exchange>) =>
  exchanges.map((exchange) => (exchange.turnId === turnId ? { ...exchange, ...change } : exchange))

export function toExchanges(turns: Turn[]): Exchange[] {
  const exchanges: Exchange[] = []
  for (const turn of turns.toSorted((a, b) => a.idx - b.idx)) {
    const last = exchanges.at(-1)
    if (turn.role === 'interviewer') {
      exchanges.push({
        turnId: turn.id,
        question: turn.text,
        topic: turn.topic,
        difficulty: turn.difficulty,
        citations: turn.citations,
        followup: last !== undefined && isFollowup(turn, last),
        remark: turn.remark,
        repeated: last?.question === turn.text,
        timeS: null,
        live: false,
        answer: null,
        feedback: null,
      })
    } else if (last) {
      last.answer = turn.text
    }
  }
  return exchanges
}

/** The saved transcript does not mark follow-ups, but they keep the topic and the cited lines. */
function isFollowup(turn: Turn, previous: Exchange): boolean {
  const lines = (citations: CodeRef[]) => citations.map(formatCodeRef).join('\n')
  return turn.topic === previous.topic && lines(turn.citations) === lines(previous.citations)
}

export interface Numbered extends Exchange {
  /** Follow-ups share the number of the question they follow. */
  number: number
}

export function withNumbers(exchanges: Exchange[]): Numbered[] {
  let number = 0
  return exchanges.map((exchange) => {
    if (!exchange.followup || number === 0) number += 1
    return { ...exchange, number }
  })
}

/** Takes the saved transcript, keeping what only this page knows: feedback and unsaved answers. */
function merge(local: Exchange[], saved: Exchange[]): Exchange[] {
  const savedIds = new Set(saved.map(({ turnId }) => turnId))
  return [
    ...saved.map((exchange) => {
      const known = local.find(({ turnId }) => turnId === exchange.turnId)
      if (!known) return exchange
      return {
        ...exchange,
        followup: known.followup,
        timeS: known.timeS,
        live: known.live,
        answer: exchange.answer ?? known.answer,
        feedback: known.feedback,
      }
    }),
    ...local.filter(({ turnId }) => !savedIds.has(turnId)),
  ]
}

const fromQuestion = (message: QuestionMessage, previous?: Exchange): Exchange => ({
  turnId: message.turn_id,
  question: message.text,
  topic: message.topic,
  difficulty: message.difficulty,
  citations: message.citations,
  followup: message.followup,
  remark: message.remark,
  repeated: previous?.question === message.text,
  timeS: message.time_s,
  live: true,
  answer: null,
  feedback: null,
})

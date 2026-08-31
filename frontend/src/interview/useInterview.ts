import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useReducer, useRef } from 'react'
import { api } from '../api/client'
import { interviewQuery, interviewsQuery } from '../api/queries'
import { getAccessToken } from '../api/session'
import type { AnswerMessage } from '../api/ws'
import { InterviewConnection } from './connection'
import { loadDraft, saveDraft } from './draft'
import { currentExchange, initialState, reduce } from './state'

export interface Submission extends Omit<AnswerMessage, 'type' | 'turn_id'> {
  /** The text did not come from the answer box, so what is in the box stays there. */
  keepDraft?: boolean
}

function socketUrl(interviewId: string): string {
  const url = new URL(`/api/v1/interviews/${interviewId}/ws`, window.location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.href
}

/** Joins an interview and stays in it until it ends or the component goes away. */
/** The server says the same when it ends the interview itself. */
export const FAREWELL = 'Thank you for talking with me. Your report is being prepared.'

export function useInterview(interviewId: string) {
  const queryClient = useQueryClient()
  const [state, dispatch] = useReducer(reduce, interviewId, (id) => ({
    ...initialState,
    draft: loadDraft(id),
  }))
  const connection = useRef<InterviewConnection | null>(null)

  useEffect(() => {
    const current = new InterviewConnection({
      url: socketUrl(interviewId),
      load: async () => {
        const interview = await api('get', '/api/v1/interviews/{interview_id}', {
          params: { interview_id: interviewId },
        })
        queryClient.setQueryData(interviewQuery(interviewId).queryKey, interview)
        return interview
      },
      getToken: () => getAccessToken(),
      dispatch,
    })
    connection.current = current
    current.start()
    return () => current.stop()
  }, [interviewId, queryClient])

  const { ended } = state
  useEffect(() => {
    // Joining and ending both change what the list of interviews should say
    void queryClient.invalidateQueries({ queryKey: interviewsQuery.queryKey, exact: true })
  }, [ended, queryClient])

  const draft = ended ? '' : state.draft
  useEffect(() => saveDraft(interviewId, draft), [interviewId, draft])

  const current = currentExchange(state)

  const submit = useCallback(
    ({ keepDraft = false, ...answer }: Submission) => {
      if (!current) return
      const sent = connection.current?.answer({ turn_id: current.turnId, ...answer })
      if (sent) dispatch({ type: 'answered', turnId: current.turnId, text: answer.text, keepDraft })
    },
    [current],
  )

  /** For when no reply comes. The server ignores it if the first copy did arrive. */
  const resendLast = useCallback(() => {
    const last = state.exchanges.at(-1)
    if (!last || last.answer === null || connection.current?.resend()) return
    // Answered before this page was loaded, so only the text is known
    connection.current?.answer({
      turn_id: last.turnId,
      text: last.answer,
      spoken: false,
      stt_confidence: null,
      ...(last.answer === '' && { out_of_time: true }),
    })
  }, [state.exchanges])

  const end = useCallback(async () => {
    const interview = await api('post', '/api/v1/interviews/{interview_id}/end', {
      params: { interview_id: interviewId },
    })
    connection.current?.stop()
    queryClient.setQueryData(interviewQuery(interviewId).queryKey, (old) =>
      old ? { ...old, ...interview } : old,
    )
    dispatch({ type: 'ended', remark: FAREWELL })
  }, [interviewId, queryClient])

  const setDraft = useCallback((text: string) => dispatch({ type: 'draft-changed', text }), [])
  // A transcript arrives a while after it was asked for, so it is added to the text as it is then
  const appendToDraft = useCallback(
    (text: string) => dispatch({ type: 'draft-appended', text }),
    [],
  )
  const retryNow = useCallback(() => connection.current?.retryNow(), [])

  return { state, current, submit, resendLast, end, setDraft, appendToDraft, retryNow }
}

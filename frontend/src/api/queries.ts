import { infiniteQueryOptions, queryOptions, QueryClient } from '@tanstack/react-query'
import { api, publicApi } from './client'
import { ApiError } from './errors'
import type { InterviewStatus } from './types'

const POLL_MS = 2000
const SLOW_POLL_MS = 5000
export const REVIEW_PAGE = 100

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 10_000,
        // Retrying a 4xx gives the same answer; retry only when the server or network failed
        retry: (count, error) =>
          count < 2 && !(error instanceof ApiError && error.status >= 400 && error.status < 500),
      },
    },
  })
}

export const configQuery = queryOptions({
  queryKey: ['config'],
  queryFn: ({ signal }) => publicApi('get', '/api/v1/config', { signal }),
  staleTime: Infinity,
})

export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: ({ signal }) => api('get', '/api/v1/auth/me', { signal }),
  staleTime: 60_000,
})

export const isBeingRead = (status: string | undefined) =>
  status === 'uploaded' || status === 'parsing'

export const resumesQuery = queryOptions({
  queryKey: ['resumes'],
  queryFn: ({ signal }) => api('get', '/api/v1/resumes', { signal }),
  refetchInterval: ({ state }) =>
    state.data?.some(({ status }) => isBeingRead(status)) ? POLL_MS : false,
})

export const isAnalysing = (status: string | undefined) =>
  status === 'queued' || status === 'running'

// Projects carry their repo and claims, so polling this one list shows an analysis progressing
export const projectsQuery = queryOptions({
  queryKey: ['projects'],
  queryFn: ({ signal }) => api('get', '/api/v1/projects', { signal }),
  refetchInterval: ({ state }) =>
    state.data?.some(({ repo }) => isAnalysing(repo?.status)) ? POLL_MS : false,
})

export const interviewsQuery = queryOptions({
  queryKey: ['interviews'],
  queryFn: ({ signal }) => api('get', '/api/v1/interviews', { signal }),
  refetchInterval: ({ state }) =>
    state.data?.some(({ status }) => status === 'scoring') ? SLOW_POLL_MS : false,
})

/** The interview no longer takes answers. */
export const isOver = (status: InterviewStatus) =>
  status === 'scoring' || status === 'done' || status === 'failed'

export const interviewQuery = (id: string) =>
  queryOptions({
    queryKey: ['interviews', id],
    queryFn: ({ signal }) =>
      api('get', '/api/v1/interviews/{interview_id}', { params: { interview_id: id }, signal }),
    refetchInterval: ({ state }) => (state.data?.status === 'scoring' ? POLL_MS : false),
  })

export const reportQuery = (interviewId: string) =>
  queryOptions({
    queryKey: ['interviews', interviewId, 'report'],
    queryFn: ({ signal }) =>
      api('get', '/api/v1/interviews/{interview_id}/report', {
        params: { interview_id: interviewId },
        signal,
      }),
  })

/** Newest first, a page at a time. */
export const reviewQuery = infiniteQueryOptions({
  queryKey: ['review'],
  queryFn: ({ signal, pageParam }) =>
    api('get', '/api/v1/reviewer/interviews', {
      query: { before: pageParam, limit: REVIEW_PAGE },
      signal,
    }),
  initialPageParam: null as string | null,
  getNextPageParam: (page) => (page.length < REVIEW_PAGE ? null : page.at(-1)?.id),
  refetchInterval: ({ state }) =>
    state.data?.pages.flat().some(({ status }) => status === 'scoring') ? SLOW_POLL_MS : false,
})

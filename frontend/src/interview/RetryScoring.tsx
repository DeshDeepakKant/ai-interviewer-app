import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { interviewQuery, interviewsQuery, reviewQuery } from '../api/queries'
import { Button } from '../components/Button'
import { ErrorText } from '../components/Feedback'

/** Scoring can fail for reasons that pass, and the answers are kept: so it can be run again. */
export function RetryScoring({
  interviewId,
  variant,
  of,
}: {
  interviewId: string
  variant?: 'primary'
  /** Whose interview, for screen readers, where several of these buttons are on one page. */
  of?: string
}) {
  const queryClient = useQueryClient()
  const retry = useMutation({
    mutationFn: () =>
      api('post', '/api/v1/interviews/{interview_id}/score', {
        params: { interview_id: interviewId },
      }),
    onSuccess: ({ status, error }) => {
      queryClient.setQueryData(
        interviewQuery(interviewId).queryKey,
        (interview) => interview && { ...interview, status, error },
      )
      return Promise.all(
        [interviewsQuery.queryKey, reviewQuery.queryKey].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey, exact: true }),
        ),
      )
    },
  })
  return (
    <>
      <Button variant={variant} busy={retry.isPending} onClick={() => retry.mutate()}>
        Score it again
        {of && <span className="sr-only">: {of}</span>}
      </Button>
      <ErrorText error={retry.error} />
    </>
  )
}

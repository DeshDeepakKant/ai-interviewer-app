import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api } from '../api/client'
import { projectsQuery } from '../api/queries'

/** Runs an API call that changes a project, then reloads the list. */
export function useProjectAction<T>(action: (input: T) => Promise<unknown>) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: action,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey }),
  })
}

export const useAnalyse = () =>
  useProjectAction((repo_id: string) =>
    api('post', '/api/v1/repos/{repo_id}/analyze', { params: { repo_id } }),
  )

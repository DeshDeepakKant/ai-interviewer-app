import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { isBeingRead, projectsQuery, resumesQuery } from '../api/queries'

/**
 * Reading a resume creates projects, so load them as soon as it has been read, whatever page is
 * open by then. Asks the server only while a resume is being read.
 */
export function useFollowResumes() {
  const queryClient = useQueryClient()
  const { data } = useQuery({
    ...resumesQuery,
    enabled: ({ state }) => state.data?.some(({ status }) => isBeingRead(status)) ?? false,
  })
  const parsed = data?.filter(({ status }) => status === 'parsed').length
  const previous = useRef(parsed)
  useEffect(() => {
    if (previous.current !== undefined && parsed !== previous.current) {
      void queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey })
    }
    previous.current = parsed
  }, [parsed, queryClient])
}

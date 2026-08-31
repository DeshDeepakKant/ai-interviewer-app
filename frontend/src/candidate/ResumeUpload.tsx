import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { FileUp } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { api } from '../api/client'
import { projectsQuery, resumesQuery } from '../api/queries'
import type { Resume } from '../api/types'
import { ErrorText, LoadError, Loading, Working } from '../components/Feedback'
import { formatDateTime } from '../lib/format'

const MAX_BYTES = 5 * 1024 * 1024

function problemWith(file: File): string | null {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
  if (!isPdf) return 'That file is not a PDF. Export your resume as a PDF and choose it again.'
  if (file.size === 0) return 'That file is empty.'
  if (file.size > MAX_BYTES) {
    const size = (file.size / 1024 / 1024).toFixed(1)
    return `That file is ${size} MB. The limit is 5 MB.`
  }
  return null
}

export function ResumeUpload() {
  const id = useId()
  const queryClient = useQueryClient()
  const resumes = useQuery(resumesQuery)
  const [problem, setProblem] = useState<string | null>(null)

  const upload = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData()
      body.append('file', file)
      return api('post', '/api/v1/resumes', { body })
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: resumesQuery.queryKey }),
  })

  useRefreshProjectsWhenParsed(resumes.data)

  const choose = (file: File | undefined) => {
    if (!file) return
    const found = problemWith(file)
    setProblem(found)
    upload.reset()
    if (!found) upload.mutate(file)
  }

  return (
    <div>
      {/* The input covers the whole box, so a click and a dropped file both reach it */}
      <div className="relative flex items-center gap-3 rounded-inset border border-dashed border-edge p-3.5 outline-offset-2 outline-pen transition-colors hover:bg-sheet has-focus-visible:outline-2">
        <FileUp aria-hidden="true" className="size-5 shrink-0 text-pen" />
        <div>
          <label htmlFor={id} className="font-[550]">
            Upload a PDF resume
          </label>
          <p id={`${id}-hint`} className="text-sm text-muted">
            Up to 5 MB. You can drop it here.
          </p>
        </div>
        <input
          id={id}
          type="file"
          accept="application/pdf,.pdf"
          aria-describedby={`${id}-hint`}
          disabled={upload.isPending}
          className="absolute inset-0 cursor-pointer opacity-0"
          onChange={(event) => {
            choose(event.target.files?.[0])
            event.target.value = '' // so choosing the same file again still counts as a change
          }}
        />
      </div>
      {upload.isPending && <Loading>Uploading</Loading>}
      <ErrorText error={problem ?? upload.error} />
      {resumes.isPending && <Loading>Loading your resumes</Loading>}
      {resumes.error && !resumes.data && (
        <LoadError error={resumes.error} onRetry={() => void resumes.refetch()} />
      )}
      {resumes.data && resumes.data.length > 0 && (
        <ul className="mt-2 space-y-2">
          {resumes.data.map((resume) => (
            <ResumeRow key={resume.id} resume={resume} />
          ))}
        </ul>
      )}
    </div>
  )
}

function ResumeRow({ resume }: { resume: Resume }) {
  return (
    <li className="rounded-inset bg-sheet px-3.5 py-3 text-sm">
      <p className="text-base font-[550]">{resume.filename}</p>
      <p className="text-muted">{formatDateTime(resume.created_at)}</p>
      <div role="status" className="mt-1.5">
        {resume.status === 'uploaded' && <Working>Waiting to be read</Working>}
        {resume.status === 'parsing' && <Working>Reading projects and claims</Working>}
        {resume.status === 'parsed' && (
          <p>
            {resume.skills.length > 0
              ? `Read. Skills mentioned: ${resume.skills.join(', ')}`
              : 'Read. No skills were listed.'}
          </p>
        )}
      </div>
      {resume.status === 'failed' && (
        <ErrorText
          error={`${resume.error ?? 'This resume could not be read.'} You can upload it again, or add projects by URL instead.`}
        />
      )}
    </li>
  )
}

/** Parsing creates projects, so load them as soon as a resume goes from being read to read. */
function useRefreshProjectsWhenParsed(resumes: Resume[] | undefined) {
  const queryClient = useQueryClient()
  const parsed = resumes?.filter(({ status }) => status === 'parsed').length
  const previous = useRef(parsed)
  useEffect(() => {
    if (previous.current !== undefined && parsed !== previous.current) {
      void queryClient.invalidateQueries({ queryKey: projectsQuery.queryKey })
    }
    previous.current = parsed
  }, [parsed, queryClient])
}

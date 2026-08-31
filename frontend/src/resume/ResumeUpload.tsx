import { useMutation, useQueryClient } from '@tanstack/react-query'
import { FileUp } from 'lucide-react'
import { useId, useState } from 'react'
import { api } from '../api/client'
import { resumesQuery } from '../api/queries'
import { ErrorText, Working } from '../components/Feedback'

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
  const [problem, setProblem] = useState<string | null>(null)

  const upload = useMutation({
    mutationFn: (file: File) => {
      const body = new FormData()
      body.append('file', file)
      return api('post', '/api/v1/resumes', { body })
    },
    // In the list at once, so that it is followed even if this page is left before the list reloads
    onSuccess: (resume) =>
      queryClient.setQueryData(resumesQuery.queryKey, (resumes) => [resume, ...(resumes ?? [])]),
    onSettled: () => queryClient.invalidateQueries({ queryKey: resumesQuery.queryKey }),
  })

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
      <div className="relative flex items-center gap-3 rounded-inset border border-dashed border-edge px-4 py-5 outline-offset-2 outline-pen transition-colors hover:bg-raised has-focus-visible:outline-2">
        <FileUp aria-hidden="true" className="size-5 shrink-0 text-pen" />
        <div>
          <label htmlFor={id} className="font-[550]">
            Choose a PDF, or drop it here
          </label>
          <p id={`${id}-hint`} className="text-sm text-muted">
            Up to 5 MB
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
      <div role="status">
        {upload.isPending && <Working className="mt-3">Uploading</Working>}
      </div>
      <ErrorText error={problem ?? upload.error} />
    </div>
  )
}

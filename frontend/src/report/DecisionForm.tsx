import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { api } from '../api/client'
import { reportQuery, reviewQuery } from '../api/queries'
import type { Decision, Report } from '../api/types'
import { Button } from '../components/Button'
import { ErrorText } from '../components/Feedback'
import { DECISIONS, decisionLabel } from './rubric'

/** The only place an outcome is set. Nothing is selected until a person selects it. */
export function DecisionForm({ report }: { report: Report }) {
  const queryClient = useQueryClient()
  const [picked, setPicked] = useState<Decision | null>(null)
  const choice = picked ?? report.decision
  const [problem, setProblem] = useState<string | null>(null)

  const save = useMutation({
    mutationFn: (decision: Decision) =>
      api('patch', '/api/v1/reports/{report_id}/decision', {
        params: { report_id: report.id },
        body: { decision },
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(reportQuery(report.interview_id).queryKey, updated)
      setPicked(null)
      return queryClient.invalidateQueries({ queryKey: reviewQuery.queryKey })
    },
  })

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    setProblem(choice ? null : 'Choose an outcome first.')
    if (choice && !save.isPending) save.mutate(choice)
  }

  return (
    <div>
      <p role="status" className={report.decision ? 'font-[600]' : 'text-muted'}>
        {report.decision
          ? `${decisionLabel(report.decision)}${report.decided_by ? ` by ${report.decided_by}` : ''}`
          : 'No decision yet.'}
      </p>
      <form onSubmit={onSubmit} className="no-print mt-3">
        <fieldset>
          <legend className="sr-only">Decision</legend>
          <div className="grid gap-2 sm:grid-cols-3 xl:grid-cols-1">
            {DECISIONS.map(({ value, title }) => (
              <label key={value} className="option font-[550]">
                <input
                  type="radio"
                  name="decision"
                  className="size-4 translate-y-0.5"
                  value={value}
                  checked={choice === value}
                  onChange={() => setPicked(value)}
                />
                {title}
              </label>
            ))}
          </div>
        </fieldset>
        <ErrorText error={problem ?? save.error} />
        <Button type="submit" variant="primary" className="mt-3 w-full sm:w-auto xl:w-full" busy={save.isPending}>
          {report.decision ? 'Change decision' : 'Record decision'}
        </Button>
      </form>
    </div>
  )
}

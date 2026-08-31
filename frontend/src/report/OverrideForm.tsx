import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type FormEvent } from 'react'
import { api } from '../api/client'
import { reportQuery, reviewQuery } from '../api/queries'
import type { Score, ScoreOverride } from '../api/types'
import { Button } from '../components/Button'
import { ErrorText } from '../components/Feedback'
import { inputClass } from '../components/Field'
import { scoreWord } from '../lib/score'

const CHOICES = [1, 2, 3, 4]
const MIN_REASON = 3
const MAX_REASON = 2000

interface OverrideFormProps {
  score: Score
  title: string
  reportId: string
  interviewId: string
}

export function OverrideForm({ score, title, reportId, interviewId }: OverrideFormProps) {
  const id = useId()
  const queryClient = useQueryClient()
  const [state, setState] = useState<'untouched' | 'open' | 'closed'>('untouched')
  const [value, setValue] = useState<number | null>(null)
  const [reason, setReason] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  const save = useMutation({
    mutationFn: (body: ScoreOverride) =>
      api('patch', '/api/v1/reports/{report_id}/scores/{score_id}', {
        params: { report_id: reportId, score_id: score.id },
        body,
      }),
    onSuccess: (updated) => {
      queryClient.setQueryData(reportQuery(interviewId).queryKey, (report) =>
        report && {
          ...report,
          scores: report.scores.map((other) => (other.id === updated.id ? updated : other)),
        },
      )
      setState('closed')
      // The overall score counts the new one: the server works it out
      return Promise.all(
        [reportQuery(interviewId).queryKey, reviewQuery.queryKey].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      )
    },
  })

  if (state !== 'open') {
    const action = score.human ? 'Change your score' : 'Give your own score'
    const open = () => {
      setValue(score.human?.score ?? null)
      setReason(score.human?.rationale ?? '')
      setProblem(null)
      save.reset()
      setState('open')
    }
    return (
      <Button
        size="sm"
        className="no-print"
        onClick={open}
        // Keyboard focus was in the form that has just gone
        autoFocus={state === 'closed'}
        aria-label={`${action}: ${title}`}
      >
        {action}
      </Button>
    )
  }

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    const rationale = reason.trim()
    if (value === null) setProblem('Choose a score from 1 to 4.')
    else if (rationale.length < MIN_REASON) setProblem('Give a reason for your score.')
    else {
      setProblem(null)
      if (!save.isPending) save.mutate({ score: value, rationale })
    }
  }

  return (
    <form onSubmit={onSubmit} className="no-print max-w-prose space-y-4 border-t border-rule pt-4">
      <fieldset>
        <legend className="font-[600]">Your score for {title.toLowerCase()}</legend>
        <p className="text-sm text-muted">Out of 4. The AI’s score stays visible beside yours.</p>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {CHOICES.map((choice) => (
            <label key={choice} className="option font-[550]">
              <input
                type="radio"
                name={`${id}-score`}
                className="size-4 translate-y-0.5"
                autoFocus={choice === (value ?? 1)}
                checked={value === choice}
                onChange={() => setValue(choice)}
              />
              <span>
                {choice}{' '}
                <span className="block text-sm font-normal text-muted">{scoreWord(choice)}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <label htmlFor={`${id}-reason`} className="font-[600]">
          Reason (required)
        </label>
        <textarea
          id={`${id}-reason`}
          rows={3}
          maxLength={MAX_REASON}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          className={`${inputClass} mt-1.5`}
        />
      </div>
      <ErrorText error={problem ?? save.error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={save.isPending}>
          Save score
        </Button>
        <Button onClick={() => setState('closed')}>Cancel</Button>
      </div>
    </form>
  )
}

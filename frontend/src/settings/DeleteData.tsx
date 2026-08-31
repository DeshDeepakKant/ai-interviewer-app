import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { api } from '../api/client'
import { ConfirmAction } from '../components/ConfirmAction'

export function DeleteData() {
  const queryClient = useQueryClient()
  const [deleted, setDeleted] = useState(false)

  const deleteAll = async () => {
    await api('delete', '/api/v1/me/data')
    await Promise.all(
      ['me', 'resumes', 'projects', 'interviews'].map((key) =>
        queryClient.invalidateQueries({ queryKey: [key] }),
      ),
    )
    setDeleted(true)
  }

  return (
    <div>
      <ConfirmAction
        trigger="Delete my data"
        question="Delete everything you have added here?"
        detail="Resumes, projects, code analyses, interviews, reports and commit emails are removed for good. Reviewers lose them too."
        confirm="Delete everything"
        cancel="Keep my data"
        danger
        onConfirm={deleteAll}
      />
      <div role="status">
        {deleted && <p className="mt-3">Your data has been deleted.</p>}
      </div>
    </div>
  )
}

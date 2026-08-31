import { screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { aUser } from '../test/fixtures'
import { callsTo, failure, mockApi, noContent } from '../test/mockApi'
import { renderApp } from '../test/renderApp'

function open(routes: Record<string, unknown> = {}) {
  const calls = mockApi({ 'GET /auth/me': aUser(), ...routes })
  return { calls, ...renderApp('/settings') }
}

const panel = (name: string) => screen.findByRole('region', { name })

it('shows the account', async () => {
  open()
  expect(await panel('Account')).toHaveTextContent(/asha@example\.com.*Candidate/)
})

it('shows a reviewer nothing that is only for candidates', async () => {
  open({ 'GET /auth/me': aUser({ role: 'reviewer' }) })
  expect(await panel('Account')).toHaveTextContent('Reviewer')
  expect(screen.getByRole('radio', { name: 'Dark' })).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Commit emails' })).not.toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'Your data' })).not.toBeInTheDocument()
})

it('changes the theme at once and remembers it', async () => {
  const { user, unmount } = open()
  const root = document.documentElement
  expect(await screen.findByRole('radio', { name: 'System' })).toBeChecked()
  await user.click(screen.getByRole('radio', { name: 'Dark' }))
  expect(root.dataset.theme).toBe('dark')

  unmount()
  renderApp('/settings')
  expect(await screen.findByRole('radio', { name: 'Dark' })).toBeChecked()
  await user.click(screen.getByRole('radio', { name: 'System' }))
  expect(root.dataset.theme).toBeUndefined()
})

describe('commit emails', () => {
  it('explains what they are for, and adds and removes them', async () => {
    const { user, calls } = open({
      'GET /auth/me': aUser({ git_emails: ['old@example.com'] }),
      'PATCH /auth/me': ({ body }: { body: { git_emails: string[] } }) => aUser(body),
    })
    const emails = await panel('Commit emails')
    expect(emails).toHaveTextContent('They show which code you wrote')
    expect(emails).toHaveTextContent('never scored')
    expect(emails).toHaveTextContent('analyse your projects again')

    await user.type(screen.getByLabelText('Add an email'), 'Work@Example.com')
    await user.click(screen.getByRole('button', { name: 'Add email' }))
    expect(await screen.findByText('work@example.com')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Remove old@example.com' }))
    await waitFor(() => expect(screen.queryByText('old@example.com')).not.toBeInTheDocument())
    expect(callsTo(calls, 'PATCH /auth/me').map(({ body }) => body)).toEqual([
      { git_emails: ['old@example.com', 'work@example.com'] },
      { git_emails: ['work@example.com'] },
    ])
  })

  it('says which email counts while there are none', async () => {
    open()
    expect(await panel('Commit emails')).toHaveTextContent('None added, so asha@example.com is used.')
  })

  it('does not add the same email twice', async () => {
    const { user, calls } = open({ 'GET /auth/me': aUser({ git_emails: ['old@example.com'] }) })
    await user.type(await screen.findByLabelText('Add an email'), 'OLD@example.com')
    await user.click(screen.getByRole('button', { name: 'Add email' }))
    expect(screen.getByRole('alert')).toHaveTextContent('already in the list')
    expect(callsTo(calls, 'PATCH /auth/me')).toHaveLength(0)
  })
})

describe('deleting data', () => {
  it('happens only after a confirmation in the page', async () => {
    const { user, calls } = open({ 'DELETE /me/data': noContent })
    await user.click(await screen.findByRole('button', { name: 'Delete my data' }))
    await user.keyboard('{Escape}')
    expect(screen.getByRole('button', { name: 'Delete my data' })).toHaveFocus()
    expect(callsTo(calls, 'DELETE /me/data')).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Delete my data' }))
    await user.click(screen.getByRole('button', { name: 'Delete everything' }))
    expect(await screen.findByText('Your data has been deleted.')).toBeInTheDocument()
  })

  it('stops showing the commit emails it deleted', async () => {
    let emails = ['asha@old.example']
    const { user } = open({
      'GET /auth/me': () => aUser({ git_emails: emails }),
      'DELETE /me/data': () => {
        emails = []
        return noContent()
      },
    })
    expect(await screen.findByText('asha@old.example')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Delete my data' }))
    await user.click(screen.getByRole('button', { name: 'Delete everything' }))
    await screen.findByText('Your data has been deleted.')
    expect(screen.queryByText('asha@old.example')).not.toBeInTheDocument()
  })

  it('keeps the confirmation open and says why when it fails', async () => {
    const { user } = open({ 'DELETE /me/data': failure(500, 'Could not delete') })
    await user.click(await screen.findByRole('button', { name: 'Delete my data' }))
    await user.click(screen.getByRole('button', { name: 'Delete everything' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not delete')
    expect(screen.queryByText('Your data has been deleted.')).not.toBeInTheDocument()
  })
})

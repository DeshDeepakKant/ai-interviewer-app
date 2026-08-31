import { screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { Role } from '../api/types'
import { aUser } from '../test/fixtures'
import { mockApi } from '../test/mockApi'
import { renderApp } from '../test/renderApp'

const CANDIDATE = ['Dashboard', 'Interviews', 'Projects', 'Resume']

test.each<[Role, string[]]>([
  ['candidate', [...CANDIDATE, 'Settings']],
  ['reviewer', ['Reviews', 'Settings']],
  ['admin', ['Reviews', ...CANDIDATE, 'Settings']],
])('the navigation of a %s has only the pages they can open', async (role, names) => {
  mockApi({ 'GET /auth/me': aUser({ role }) })
  renderApp('/settings')
  const nav = within(await screen.findByRole('navigation', { name: 'Main' }))
  expect(nav.getAllByRole('link').map((link) => link.textContent)).toEqual(names)
  expect(nav.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page')
})

test('a page that does not exist keeps the navigation', async () => {
  mockApi({ 'GET /auth/me': aUser() })
  renderApp('/nowhere')
  expect(await screen.findByRole('heading', { name: 'There is no page here' })).toBeVisible()
  expect(screen.getByRole('navigation', { name: 'Main' })).toBeVisible()
})

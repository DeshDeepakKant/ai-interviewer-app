import '@testing-library/jest-dom/vitest'
import { cleanup, configure } from '@testing-library/react'
import { afterEach, beforeEach, vi } from 'vitest'
import { endSession } from '../api/session'

// The first page of a file takes longer than the default of one second on a busy computer
configure({ asyncUtilTimeout: 3000 })

beforeEach(() => {
  vi.stubGlobal('scrollTo', vi.fn()) // jsdom does not implement it
})

afterEach(() => {
  cleanup()
  endSession()
  localStorage.clear()
  sessionStorage.clear()
  vi.useRealTimers()
})

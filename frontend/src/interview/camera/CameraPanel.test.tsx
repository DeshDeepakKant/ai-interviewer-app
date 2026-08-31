import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { stubMicrophone, stubPlayback } from '../../test/fakeRecorder'
import { CameraPanel } from './CameraPanel'
import { loadFaceCounter } from './faceCounter'

vi.mock('./faceCounter', () => ({ loadFaceCounter: vi.fn() }))

let faces = 1

beforeEach(() => {
  faces = 1
  vi.useFakeTimers({ shouldAdvanceTime: true })
  vi.mocked(loadFaceCounter).mockResolvedValue(() => Promise.resolve(faces))
  stubPlayback()
  vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(320)
})

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

describe('the camera in the corner', () => {
  it('says when the candidate is not in view, but not for one missed frame', async () => {
    stubMicrophone()
    render(<CameraPanel />)
    expect(await screen.findByText('You are on camera')).toBeInTheDocument()

    faces = 0
    await wait(1100)
    expect(screen.getByText('You are on camera')).toBeInTheDocument()
    await wait(3000)
    expect(screen.getByText('You are not in view')).toBeInTheDocument()

    faces = 2
    await wait(1100)
    expect(screen.getByText('More than one person is in view')).toBeInTheDocument()
  })

  it('carries on without a camera when it is refused', async () => {
    stubMicrophone(new DOMException('no', 'NotAllowedError'))
    render(<CameraPanel />)

    expect(await screen.findByText(/You can carry on without it/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try the camera' })).toBeInTheDocument()
  })

  it('lets go of the camera when it leaves the page', async () => {
    const { track } = stubMicrophone()
    const { unmount } = render(<CameraPanel />)
    await screen.findByText('You are on camera')

    unmount()
    expect(track.stop).toHaveBeenCalled()
  })
})

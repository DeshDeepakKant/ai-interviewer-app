import { useEffect, useState } from 'react'

/** Not every browser can: Safari on an iPhone cannot. */
export const canFillScreen = () => typeof document.documentElement.requestFullscreen === 'function'

/** Browsers allow this only from a click. A refusal is not an error: the page works either way. */
export function enterFullscreen(): void {
  if (canFillScreen() && !document.fullscreenElement) {
    void document.documentElement.requestFullscreen().catch(() => undefined)
  }
}

export function leaveFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
}

/** Whether the page fills the screen now, and whether this browser can make it do so. */
export function useFullscreen() {
  const [full, setFull] = useState(() => Boolean(document.fullscreenElement))
  useEffect(() => {
    const update = () => setFull(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', update)
    return () => document.removeEventListener('fullscreenchange', update)
  }, [])
  return { full, supported: canFillScreen(), enter: enterFullscreen }
}

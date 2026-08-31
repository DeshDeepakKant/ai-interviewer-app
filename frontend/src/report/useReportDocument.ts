import { useEffect } from 'react'
import { useLocation } from 'react-router'

/**
 * Follows `#turn-<id>` and `#score-<area>` links into the report. The browser cannot: the
 * report loads after the address does, and an answer may be in a part that is closed.
 */
export function useHashTarget(): string {
  // The key changes with every click, also on a link to where the page already is
  const { hash, key } = useLocation()
  useEffect(() => {
    const target = hash ? document.getElementById(hash.slice(1)) : null
    if (!target) return
    let closed = target.closest('details')
    while (closed) {
      closed.open = true
      closed = closed.parentElement?.closest('details') ?? null
    }
    target.scrollIntoView({ block: 'start' })
    target.focus({ preventScroll: true })
  }, [hash, key])
  return hash
}

/** Paper cannot be opened: everything is, while the page is printed. */
export function useOpenWhilePrinting() {
  useEffect(() => {
    let opened: HTMLDetailsElement[] = []
    const open = () => {
      opened = [...document.querySelectorAll<HTMLDetailsElement>('main details:not([open])')]
      for (const details of opened) details.open = true
    }
    const close = () => {
      for (const details of opened) details.open = false
      opened = []
    }
    window.addEventListener('beforeprint', open)
    window.addEventListener('afterprint', close)
    return () => {
      window.removeEventListener('beforeprint', open)
      window.removeEventListener('afterprint', close)
    }
  }, [])
}

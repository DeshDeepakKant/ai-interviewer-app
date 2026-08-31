import { describe, expect, it } from 'vitest'
import { createSpeechDetector, DONE_MS, PAUSE_MS, TICK_MS, type SpeechEvent } from './speech'

type Detector = ReturnType<typeof createSpeechDetector>

/** Feeds one loudness for a while and returns what changed. */
function hear(detector: Detector, level: number, ms: number): SpeechEvent[] {
  const events: SpeechEvent[] = []
  for (let time = 0; time < ms; time += TICK_MS) {
    const event = detector.feed(level)
    if (event) events.push(event)
  }
  return events
}

describe('the speech detector', () => {
  it('notices speech, then a pause to think, then the end', () => {
    const detector = createSpeechDetector()
    expect(hear(detector, 0.002, 2000)).toEqual([])
    expect(hear(detector, 0.2, 1000)).toEqual(['started'])
    expect(hear(detector, 0.002, PAUSE_MS)).toEqual(['paused'])
    expect(hear(detector, 0.2, 1000)).toEqual(['started'])
    expect(hear(detector, 0.002, DONE_MS * 2)).toEqual(['paused', 'done'])
  })

  it('takes a click or a cough for neither', () => {
    const detector = createSpeechDetector()
    expect(hear(detector, 0.5, TICK_MS)).toEqual([])
    expect(hear(detector, 0.002, DONE_MS * 2)).toEqual([])
  })

  it('learns the noise of the room', () => {
    const detector = createSpeechDetector()
    hear(detector, 0.012, 5000) // a fan, just under the quietest speech
    expect(hear(detector, 0.03, 1000)).toEqual([])
    expect(hear(detector, 0.2, 1000)).toEqual(['started'])
  })

  it('stops counting a noise that never ends as speech', () => {
    const detector = createSpeechDetector()
    expect(hear(detector, 0.05, 120_000)).toContain('paused')
    expect(detector.speaking).toBe(false)
  })
})

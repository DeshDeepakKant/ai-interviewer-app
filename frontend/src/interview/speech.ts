/**
 * Tells speech from silence by loudness alone. It learns how loud the room is, so that a fan or a
 * humming laptop does not count as talking.
 */
export const TICK_MS = 100
/** This much silence after speaking is a pause: what was said so far can be written down. */
export const PAUSE_MS = 1500
/** This much silence after speaking means the answer may be finished. */
export const DONE_MS = 5000
const START_MS = 200
/** Anything quieter than this is never speech. */
export const MIN_LEVEL = 0.015
const OVER_NOISE = 3

export type SpeechEvent = 'started' | 'paused' | 'done' | null

export function createSpeechDetector() {
  let floor = MIN_LEVEL / OVER_NOISE
  let speaking = false
  let loud = 0
  let quiet = 0
  /** Something was said since the last `done`. */
  let said = false

  return {
    get speaking() {
      return speaking
    },
    /** Takes the loudness of the last tick, from 0 to 1, and says what changed. */
    feed(level: number): SpeechEvent {
      const isLoud = level > Math.max(MIN_LEVEL, floor * OVER_NOISE)
      // Quiet teaches the floor quickly. Sound does slowly, so that a noise which never stops
      // ends up counting as background.
      floor += (level - floor) * (isLoud ? 0.002 : 0.05)
      loud = isLoud ? loud + TICK_MS : 0
      quiet = isLoud ? 0 : quiet + TICK_MS
      if (!speaking && loud >= START_MS) {
        speaking = said = true
        return 'started'
      }
      if (speaking && quiet >= PAUSE_MS) {
        speaking = false
        return 'paused'
      }
      if (!speaking && said && quiet >= DONE_MS) {
        said = false
        return 'done'
      }
      return null
    },
    reset() {
      speaking = said = false
      loud = quiet = 0
    },
  }
}

/** The loudness of a stretch of sound, from 0 to 1. */
export function loudness(samples: Float32Array): number {
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.sqrt(sum / samples.length)
}

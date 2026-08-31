/** Opening the camera and the microphone. What is thrown is a sentence the candidate can read. */

// Formats the server accepts, best first. Browsers differ: Safari records only MP4.
const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']

export class DeviceError extends Error {}

export interface Microphone {
  stream: MediaStream
  /** How loud it is right now can be read from this. */
  analyser: AnalyserNode
  mimeType: string
  /** False when the browser keeps audio asleep because nobody has clicked on this page yet. */
  awake: boolean
  close: () => void
}

export async function openMicrophone(): Promise<Microphone> {
  const mimeType =
    typeof MediaRecorder !== 'undefined' && 'mediaDevices' in navigator
      ? TYPES.find((type) => MediaRecorder.isTypeSupported(type))
      : undefined
  if (!mimeType || typeof AudioContext === 'undefined') {
    throw new DeviceError(
      'This browser cannot record audio on this page. Type your answer instead.',
    )
  }
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    })
  } catch (error) {
    throw new DeviceError(microphoneProblem(error), { cause: error })
  }
  const context = new AudioContext()
  // Without a click on this page since it loaded, the browser keeps audio asleep
  await Promise.race([context.resume(), new Promise((done) => setTimeout(done, 500))])
  const analyser = context.createAnalyser()
  context.createMediaStreamSource(stream).connect(analyser)
  return {
    stream,
    analyser,
    mimeType,
    awake: context.state === 'running',
    close: () => {
      release(stream)
      if (context.state !== 'closed') void context.close()
    },
  }
}

/** A small picture: it is only shown to the candidate, never recorded or sent. */
export async function openCamera(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: { width: 320, height: 240, facingMode: 'user' },
    })
  } catch (error) {
    throw new DeviceError(cameraProblem(error), { cause: error })
  }
}

export function release(media: MediaStream): void {
  for (const track of media.getTracks()) track.stop()
}

const nameOf = (error: unknown) => (error instanceof DOMException ? error.name : '')

function microphoneProblem(error: unknown): string {
  switch (nameOf(error)) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Microphone access was refused. To speak, allow the microphone for this site in your browser’s settings. You can type your answer instead.'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No microphone was found. Type your answer instead.'
    case 'NotReadableError':
      return 'The microphone is in use by another app, or could not be started. Type your answer instead.'
    default:
      return 'The microphone could not be started. Type your answer instead.'
  }
}

function cameraProblem(error: unknown): string {
  switch (nameOf(error)) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Camera access was refused. To use it, allow the camera for this site in your browser’s settings.'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No camera was found.'
    case 'NotReadableError':
      return 'The camera is in use by another app, or could not be started.'
    default:
      return 'The camera could not be started.'
  }
}

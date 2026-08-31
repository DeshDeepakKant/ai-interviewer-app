/** Counts the faces in a video frame. It runs in the browser: no picture leaves the device. */
export type FaceCounter = (video: HTMLVideoElement) => Promise<number>

/** The model files are served by this app, from `public/models`. */
const MODELS = '/models'

/** Loaded only when a camera is on, so that no other page pays for it. */
export async function loadFaceCounter(): Promise<FaceCounter> {
  const faceapi = await import('@vladmandic/face-api')
  await faceapi.nets.tinyFaceDetector.loadFromUri(MODELS)
  const options = new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.4 })
  return async (video) => (await faceapi.detectAllFaces(video, options)).length
}

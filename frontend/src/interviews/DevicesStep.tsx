import { Check, Maximize, Video } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '../components/Button'
import { Chip } from '../components/Chip'
import { ErrorText } from '../components/Feedback'
import { Section } from '../components/Section'
import { DeviceError, openCamera, openMicrophone, release, type Microphone } from '../interview/devices'
import { canFillScreen } from '../interview/fullscreen'
import { LevelMeter } from '../interview/LevelMeter'
import { MIN_LEVEL } from '../interview/speech'

export function DevicesStep({
  voice,
  starting,
  error,
  onBack,
  onStart,
}: {
  voice: boolean
  starting: boolean
  error: unknown
  onBack: () => void
  onStart: () => void
}) {
  return (
    <Section
      title={voice ? 'Do your devices work?' : 'Does your camera work?'}
      note="You can skip these checks. Typing always works."
    >
      <div className={`grid gap-x-6 gap-y-7 sm:grid-cols-2 ${voice ? 'lg:grid-cols-3' : ''}`}>
        <CameraCheck />
        {voice && <MicrophoneCheck />}
        <Device
          title="Full screen"
          preview={<Maximize aria-hidden="true" className="size-6 text-muted" />}
          result={canFillScreen() ? 'works' : 'none'}
          text={
            canFillScreen()
              ? 'The interview fills your screen when you begin.'
              : 'This browser cannot fill the screen. The interview runs in the window instead.'
          }
        />
      </div>
      <ErrorText error={error} />
      <div className="mt-6 flex flex-wrap items-center gap-2">
        <Button variant="primary" busy={starting} onClick={onStart}>
          Start interview
        </Button>
        <Button busy={starting} onClick={onBack}>
          Back
        </Button>
        <p className="text-sm text-muted sm:ml-2">The clock does not run yet.</p>
      </div>
    </Section>
  )
}

type Check = 'idle' | 'starting' | 'on'

/** Opens a device on request, and lets go of it when this step is left. */
function useDevice<T>(open: () => Promise<T>, close: (device: T) => void) {
  const [device, setDevice] = useState<T | null>(null)
  const [check, setCheck] = useState<Check>('idle')
  const [problem, setProblem] = useState<string | null>(null)
  const held = useRef<T | null>(null)
  const left = useRef(false)
  useEffect(() => {
    left.current = false
    return () => {
      left.current = true
      if (held.current !== null) close(held.current)
      held.current = null
    }
  }, [close])

  const start = async () => {
    setCheck('starting')
    setProblem(null)
    try {
      const opened = await open()
      if (left.current) return close(opened)
      held.current = opened
      setDevice(opened)
      setCheck('on')
    } catch (caught) {
      setProblem(caught instanceof DeviceError ? caught.message : 'It could not be started.')
      setCheck('idle')
    }
  }
  return { device, check, problem, start: () => void start() }
}

function CameraCheck() {
  const { device, check, problem, start } = useDevice(openCamera, release)
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (video.current) video.current.srcObject = device
  }, [device])
  return (
    <Device
      title="Camera"
      preview={
        <>
          <video
            ref={video}
            autoPlay
            muted
            playsInline
            aria-label="What your camera sees"
            className={`size-full -scale-x-100 object-contain ${device ? '' : 'hidden'}`}
          />
          {!device && <Video aria-hidden="true" className="size-6 text-muted" />}
        </>
      }
      result={device ? 'works' : problem ? 'none' : null}
      text="Shows you during the interview and checks that you are there. The picture stays on your device: nothing is recorded or sent."
      problem={problem}
      action={
        !device && (
          <Button size="sm" busy={check === 'starting'} onClick={start}>
            {check === 'starting' ? 'Waiting for the camera' : problem ? 'Try again' : 'Check camera'}
          </Button>
        )
      }
    />
  )
}

async function openAwakeMicrophone(): Promise<Microphone> {
  const microphone = await openMicrophone()
  if (microphone.awake) return microphone
  microphone.close()
  throw new DeviceError('Your browser needs one more click to start listening.')
}

const closeMicrophone = (microphone: Microphone) => microphone.close()

function MicrophoneCheck() {
  const { device, check, problem, start } = useDevice(openAwakeMicrophone, closeMicrophone)
  const [heard, setHeard] = useState(false)
  const onLevel = useCallback((level: number) => {
    if (level > MIN_LEVEL) setHeard(true)
  }, [])
  return (
    <Device
      title="Microphone"
      preview={<LevelMeter analyser={device?.analyser ?? null} onLevel={onLevel} />}
      result={device && heard ? 'works' : problem ? 'none' : null}
      text="For speaking your answers. What you say is sent to Gnani.ai to be written down."
      problem={problem}
      action={
        device ? (
          <p role="status" className="text-sm font-[600]">
            {heard ? 'We can hear you.' : 'Say something. The bars should move.'}
          </p>
        ) : (
          <Button size="sm" busy={check === 'starting'} onClick={start}>
            {check === 'starting'
              ? 'Waiting for the microphone'
              : problem
                ? 'Try again'
                : 'Check microphone'}
          </Button>
        )
      }
    />
  )
}

function Device({
  title,
  preview,
  result,
  text,
  problem,
  action,
}: {
  title: string
  preview: ReactNode
  /** Null while it has not been checked. */
  result: 'works' | 'none' | null
  text: string
  problem?: string | null
  action?: ReactNode
}) {
  return (
    <div className="min-w-0">
      <div className="grid h-40 place-items-center overflow-hidden rounded-inset bg-raised">
        {preview}
      </div>
      <div className="mt-3 flex min-h-6 items-center justify-between gap-3">
        <h3>{title}</h3>
        <span role="status">
          {result === 'works' && <Chip icon={Check}>Works</Chip>}
          {result === 'none' && <Chip tone="caution">Not available</Chip>}
        </span>
      </div>
      <p className="mt-1 text-sm text-muted">{text}</p>
      <ErrorText error={problem} />
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}

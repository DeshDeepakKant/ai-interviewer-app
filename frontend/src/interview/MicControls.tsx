/**
 * What the microphone is doing, large enough to see from the corner of the eye. Spoken words land
 * in the answer box, where they can be corrected. Only the words are assessed, never fluency or
 * accent.
 */
import { Mic, MicOff, PencilLine, Volume2, type LucideIcon } from 'lucide-react'
import { Button } from '../components/Button'
import { ErrorText } from '../components/Feedback'
import { LevelMeter } from './LevelMeter'
import type { HandsFree } from './useHandsFree'

interface MicStatusProps {
  mic: HandsFree
  /** There are spoken words in the box already. */
  spoken: boolean
  /** The interviewer is speaking. */
  reading: boolean
  /** There is a question to answer. */
  waiting: boolean
}

export function MicStatus({ mic, spoken, reading, waiting }: MicStatusProps) {
  const { icon: Icon, title, text, live } = describe(mic, { spoken, reading, waiting })
  return (
    <div>
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className={`grid size-11 shrink-0 place-items-center rounded-full ${live ? 'bg-pen-wash text-pen' : 'bg-raised text-muted'}`}
        >
          <Icon className="size-5.5" />
        </span>
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
          {/* Always mounted, so that each change inside it is announced */}
          <p role="status" className="text-2xl leading-tight font-[620]">
            {title}
          </p>
          <LevelMeter analyser={mic.analyser} className="h-7" />
        </div>
      </div>
      <p className="mt-2 text-sm text-muted">{text}</p>
      <Button size="sm" className="mt-2.5" onClick={mic.toggle}>
        {mic.on ? 'Turn mic off' : 'Turn mic on'}
      </Button>
      <ErrorText error={mic.problem} />
      {mic.retry && (
        <Button size="sm" className="mt-3" onClick={mic.retry}>
          Try transcribing again
        </Button>
      )}
    </div>
  )
}

interface Look {
  icon: LucideIcon
  title: string
  text: string
  /** The microphone is taking in what is said. */
  live?: boolean
}

function describe(
  mic: HandsFree,
  { spoken, reading, waiting }: Omit<MicStatusProps, 'mic'>,
): Look {
  if (mic.phase === 'off') {
    return { icon: MicOff, title: 'Mic off', text: 'Type your answer, or turn the mic on.' }
  }
  if (mic.phase === 'starting') {
    return { icon: Mic, title: 'Starting the mic', text: 'Allow it if your browser asks.' }
  }
  if (mic.phase === 'speaking') {
    return {
      icon: Mic,
      title: 'Hearing you',
      text: 'Pause to think as long as you like, then carry on.',
      live: true,
    }
  }
  if (mic.busy) {
    return { icon: PencilLine, title: 'Writing down', text: 'Your words will be in the box soon.' }
  }
  if (reading) {
    return {
      icon: Volume2,
      title: 'Interviewer speaking',
      text: 'The mic listens again when they finish.',
    }
  }
  if (!waiting) {
    return { icon: Mic, title: 'Mic paused', text: 'It listens again with the next question.' }
  }
  return {
    icon: Mic,
    title: 'Listening',
    text: mic.heardNothing
      ? 'No words were made out. Say it again, or type your answer.'
      : spoken
        ? 'Carry on, or correct anything misheard.'
        : 'Answer or ask when you are ready. You can also type.',
    live: true,
  }
}

/**
 * The microphone's button and what it is doing. Spoken words land in the answer box, where they
 * can be corrected. Only the words are assessed, never fluency or accent.
 */
import { Mic, MicOff } from 'lucide-react'
import { Button } from '../components/Button'
import { ErrorText } from '../components/Feedback'
import type { HandsFree } from './useHandsFree'

export function MicButton({ mic }: { mic: HandsFree }) {
  return (
    <Button onClick={mic.toggle}>
      {mic.on ? (
        <MicOff aria-hidden="true" className="size-4" />
      ) : (
        <Mic aria-hidden="true" className="size-4" />
      )}
      {mic.on ? 'Turn mic off' : 'Turn mic on'}
    </Button>
  )
}

interface MicStatusProps {
  mic: HandsFree
  spoken: boolean
  /** Seconds until the answer is sent by itself, or null if it will not be. */
  sendingIn: number | null
  onKeepEditing: () => void
}

export function MicStatus({ mic, spoken, sendingIn, onKeepEditing }: MicStatusProps) {
  return (
    <div className="mt-2 px-1">
      <div className="flex flex-wrap items-center gap-x-2 text-sm">
        {mic.phase === 'speaking' && (
          <span aria-hidden="true" className="inline-block size-2.5 animate-pulse rounded-full bg-current" />
        )}
        {/* Always mounted, so that each change inside it is announced */}
        <p role="status">{message(mic, spoken)}</p>
      </div>
      {sendingIn !== null && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <p className="font-[600]">Sounds like you have finished.</p>
          {/* Shown, not read out every second */}
          <p className="tabular-nums">Sending in {sendingIn} s. Speak to add more.</p>
          <Button onClick={onKeepEditing}>Keep editing</Button>
        </div>
      )}
      <ErrorText error={mic.problem} />
      {mic.retry && (
        <Button className="mt-3" onClick={mic.retry}>
          Try transcribing again
        </Button>
      )}
    </div>
  )
}

function message(mic: HandsFree, spoken: boolean): string | null {
  if (mic.phase === 'starting') return 'Waiting for the microphone. Allow it if your browser asks.'
  if (mic.phase === 'speaking') return 'Hearing you…'
  if (mic.busy) return 'Writing down what you said…'
  if (mic.heardNothing) return 'No words were made out. Say it again, or type your answer.'
  if (spoken) return 'Pause to think as long as you like, then carry on. Correct anything misheard.'
  if (mic.phase === 'listening') return 'Listening. Start speaking when you are ready, or type.'
  return null
}

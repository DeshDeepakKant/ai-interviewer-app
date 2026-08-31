import { RotateCcw, Square, Volume2, VolumeX } from 'lucide-react'
import { Button } from '../components/Button'
import type { Voice } from './useVoice'

const BARS = ['h-2', 'h-4', 'h-5', 'h-3.5', 'h-2']

/** The other side of the conversation: whether they speak, think or wait, and their voice. */
export function Interviewer({
  voice,
  waiting,
  onReadAgain,
}: {
  voice: Voice
  /** There is a question to answer. */
  waiting: boolean
  onReadAgain: () => void
}) {
  const speaking = voice.busy
  return (
    <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-3 border-b border-rule pb-4">
      <span
        aria-hidden="true"
        className={`flex size-11 shrink-0 items-center justify-center gap-[3px] rounded-full ${speaking ? 'bg-press' : 'bg-raised'}`}
      >
        {BARS.map((height, bar) => (
          <span
            key={bar}
            style={{ animationDelay: `${bar * 110}ms` }}
            className={`w-[3px] rounded-full ${speaking ? `voice-bar bg-on-press ${height}` : 'h-1 bg-muted'}`}
          />
        ))}
      </span>
      <div className="min-w-[9.5rem] flex-1">
        <p className="leading-tight font-[620]">Interviewer</p>
        <p className="text-sm text-muted">
          {speaking ? 'Speaking' : waiting ? 'Listening. Ask if anything is unclear.' : 'Thinking'}
        </p>
      </div>
      {voice.available && (
        <div className="flex items-center gap-2">
          {voice.phase === 'blocked' ? (
            <Button size="sm" variant="primary" onClick={voice.resume}>
              <Volume2 aria-hidden="true" className="size-4" />
              Hear the question
            </Button>
          ) : speaking ? (
            <Button size="sm" onClick={voice.stop}>
              <Square aria-hidden="true" className="size-3.5 fill-current" />
              Stop reading
            </Button>
          ) : (
            waiting && (
              <Button size="sm" onClick={onReadAgain}>
                <RotateCcw aria-hidden="true" className="size-4" />
                {voice.on ? 'Read again' : 'Read aloud'}
              </Button>
            )
          )}
          <Button
            size="sm"
            aria-pressed={voice.on}
            aria-label="Read every question aloud"
            title={voice.on ? 'Every question is read aloud' : 'Questions are not read aloud'}
            onClick={voice.toggle}
          >
            {voice.on ? (
              <Volume2 aria-hidden="true" className="size-4" />
            ) : (
              <VolumeX aria-hidden="true" className="size-4" />
            )}
          </Button>
        </div>
      )}
      {voice.failed && (
        <p role="status" className="w-full text-sm text-muted">
          The voice is not working right now. Everything it says is written here.
        </p>
      )}
    </div>
  )
}

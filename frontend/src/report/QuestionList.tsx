import { Check, ChevronDown, Minus, type LucideIcon } from 'lucide-react'
import type { QuestionReview, Report, Score } from '../api/types'
import { CodeRefList } from '../components/CodeRef'
import { ScoreMeter, ScoreText } from '../components/ScoreMeter'
import { Section } from '../components/Section'
import { TextWithCode } from '../components/TextWithCode'
import { formatPercent } from '../lib/format'
import { groupQuestions, markQuotes, quotesFrom } from './questions'
import { dimensionTitle } from './rubric'

const NO_ANSWER = {
  skipped: 'Skipped',
  clarified: 'Asked back',
  unanswered: 'Not answered',
}

/** Every question with its answer and how it was judged. `hash` marks the answer a link led to. */
export function QuestionList({ report, hash }: { report: Report; hash: string }) {
  const { questions, scores, project_names: projects } = report
  if (questions.length === 0) return null
  const firstAnswered = questions.find(({ outcome }) => outcome === 'answered')
  const marks = questions.some(
    ({ answer, answer_turn_id }) =>
      answer && markQuotes(answer, quotesFrom(scores, answer_turn_id)).some(({ quoted }) => quoted),
  )
  // Topics start with the project's name, which says nothing new when there is only one
  const topicOf = ({ topic }: QuestionReview) =>
    projects.length === 1 ? topic.replace(`${projects[0]}: `, '') : topic
  const entry = (question: QuestionReview, title: string, area: QuestionReview['focus']) => (
    <Entry
      question={question}
      reply={questions[questions.indexOf(question) + 1]?.remark ?? null}
      title={title}
      area={area}
      scores={scores}
      open={question === firstAnswered}
      found={hash === `#turn-${question.answer_turn_id}`}
    />
  )
  return (
    <Section
      title="Question by question"
      note={
        marks && (
          <>
            The words a score rests on are <mark className="rounded-chip bg-select px-1 text-select-ink">marked</mark>.
          </>
        )
      }
      flush
      className="overflow-hidden print:break-inside-auto!"
    >
      <ol className="@container divide-y divide-rule border-t border-rule">
        {groupQuestions(questions).map(({ main, followups }) => (
          <li key={main.turn_id}>
            {entry(main, `${main.number}. ${topicOf(main)}`, main.focus)}
            {followups.length > 0 && (
              <ol className="mr-[calc(var(--pad)-1rem)] mb-3 ml-(--pad) border-l-2 border-rule">
                {followups.map((question, index) => {
                  const before = followups[index - 1] ?? main
                  const title =
                    before.outcome !== 'clarified'
                      ? 'Follow-up'
                      : question.question === before.question
                        ? 'The same question again'
                        : 'In simpler words'
                  // Mostly it is about the same area as the question it follows
                  const area = question.focus === main.focus ? null : question.focus
                  return (
                    <li key={question.turn_id} className="[--pad:1rem]">
                      {entry(question, title, area)}
                    </li>
                  )
                })}
              </ol>
            )}
          </li>
        ))}
      </ol>
    </Section>
  )
}

interface EntryProps {
  question: QuestionReview
  /** What the interviewer said next. Shown where the candidate asked something. */
  reply: string | null
  title: string
  area: QuestionReview['focus']
  scores: Score[]
  open: boolean
  found: boolean
}

function Entry({ question, reply, title, area, scores, open, found }: EntryProps) {
  const { outcome, level } = question
  const heading = (
    <h3 className="flex flex-wrap items-baseline gap-x-3">
      {title} {area && <span className="text-sm font-[450] text-muted">{dimensionTitle(area)}</span>}
    </h3>
  )

  if (outcome !== 'answered') {
    return (
      <div
        id={`turn-${question.answer_turn_id ?? question.turn_id}`}
        tabIndex={-1}
        className="scroll-mt-6 px-(--pad) py-3"
      >
        <div className="flex items-baseline justify-between gap-6">
          {heading}
          <p className="shrink-0 text-sm text-muted">{NO_ANSWER[outcome]}</p>
        </div>
        <p className="max-w-prose text-sm text-muted">
          <TextWithCode text={question.question} />
        </p>
        {outcome === 'clarified' && question.answer && (
          <dl className="mt-2 grid max-w-prose grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
            <dt className="font-[600] text-pen">Candidate</dt>
            <dd>{question.answer}</dd>
            {reply && (
              <>
                <dt className="font-[600]">Interviewer</dt>
                <dd>
                  <TextWithCode text={reply} />
                </dd>
              </>
            )}
          </dl>
        )}
        {question.answer === '' && question.comment && (
          <p className="mt-1 text-sm text-muted">{question.comment}</p>
        )}
      </div>
    )
  }

  return (
    <details open={open} className="group print:break-inside-avoid">
      <summary className="flex cursor-pointer list-none items-start justify-between gap-6 px-(--pad) py-3 -outline-offset-2 hover:bg-raised">
        <span className="min-w-0">
          {heading}
          <span className="line-clamp-1 text-sm text-muted group-open:hidden">
            <TextWithCode text={question.question} />
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-3">
          {level !== null && (
            <>
              <ScoreMeter value={level} className="hidden w-16 @lg:block" />
              <ScoreText value={level} />
            </>
          )}
          <ChevronDown
            aria-hidden="true"
            className="no-print size-4 text-muted transition-transform duration-150 group-open:rotate-180"
          />
        </span>
      </summary>
      <Exchange question={question} scores={scores} found={found} />
    </details>
  )
}

/** What was asked and answered, with the verdict on it beside it where there is room. */
function Exchange({
  question,
  scores,
  found,
}: Pick<EntryProps, 'question' | 'scores' | 'found'>) {
  const { covered_points: covered, missing_points: missing, comment } = question
  const judged = Boolean(comment) || covered.length + missing.length > 0
  return (
    <div
      className={`grid gap-x-12 gap-y-5 px-(--pad) pt-1 pb-5 ${judged ? '@xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]' : ''}`}
    >
      <div className="min-w-0 space-y-3">
        <p className="max-w-prose leading-snug font-[550]">
          <TextWithCode text={question.question} />
        </p>
        <CodeRefList label="Code cited" values={question.citations} />
        <div
          id={`turn-${question.answer_turn_id}`}
          tabIndex={-1}
          className={`answer scroll-mt-6 ${found ? 'outline-2 outline-select-bar' : 'focus:outline-none'}`}
        >
          <p className="text-sm font-[550] text-pen">Answer{spokenNote(question)}</p>
          <p className="whitespace-pre-wrap">
            {markQuotes(question.answer ?? '', quotesFrom(scores, question.answer_turn_id)).map(
              ({ text, quoted }, index) =>
                quoted ? (
                  <mark key={index} className="box-decoration-clone bg-select text-select-ink">
                    {text}
                  </mark>
                ) : (
                  text
                ),
            )}
          </p>
        </div>
      </div>
      {judged && (
        <div className="space-y-3">
          {comment && (
            <p className="max-w-prose">
              <TextWithCode text={comment} />
            </p>
          )}
          <PointList title="Covered" icon={Check} points={covered} />
          <PointList title="Missing" icon={Minus} points={missing} />
        </div>
      )}
    </div>
  )
}

/** The speech service may not say how sure it was. */
function spokenNote({ spoken, stt_confidence: confidence }: QuestionReview): string {
  if (!spoken) return ''
  const said = ', written down from speech'
  return confidence === null
    ? said
    : `${said} (transcription confidence ${formatPercent(confidence)})`
}

function PointList({
  title,
  icon: Icon,
  points,
}: {
  title: string
  icon: LucideIcon
  points: string[]
}) {
  if (points.length === 0) return null
  return (
    <div>
      <h4 className="text-sm font-[600]">{title}</h4>
      <ul className="mt-1 space-y-1">
        {points.map((point, index) => (
          <li key={index} className="flex max-w-prose items-start gap-2 text-sm">
            <Icon aria-hidden="true" className="mt-1 size-3.5 shrink-0 text-muted" strokeWidth={2.5} />
            <span className="min-w-0">
              <TextWithCode text={point} />
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

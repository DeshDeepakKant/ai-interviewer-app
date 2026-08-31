/**
 * Tells a doubt from an answer in what was just said, so that a doubt goes to the interviewer at
 * once. It only decides how soon something is sent and whether it joins the answer. What it means
 * is judged by the server.
 */

/** Anything longer is more than a question. */
const MAX_WORDS = 24

const LEAD_IN =
  /^(?:(?:um+|uh+|er+|ah+|oh|ok|okay|so|and|but|wait|well|actually|sorry|hey|hi|hello|yes|yeah|no|please|excuse me|one thing|just)[\s,.]+)+/

const ASKS = [
  /^(?:can|could|would|will) you (?:please |just |also )*(?:repeat|explain|clarify|tell|say|rephrase|simplify|elaborate|give|help|hear|read|define|be more)\b/,
  /^(?:can|could|should|may|shall|do) i (?:ask|answer|talk|speak|explain|assume|describe|cover|start|also|just|have|get|take|mention|need|use)\b/,
  /^(?:what|which) (?:do you mean|does|did you|exactly do you|is meant|are you|part|one|file|function|class|code|line|module|section|project)\b/,
  /^what(?: is|s| was| are| were) (?:the question|that|this|meant|you|your|the meaning|an? )/,
  /^(?:do|did|are|were) you (?:mean|want|asking|talking|referring|looking|expecting|saying)\b/,
  /^(?:is|are) (?:it|this|that|you|the question|we) (?:about|asking|referring|related|talking|only|okay|ok|fine|correct|right)\b/,
  /^(?:how|where) (?:do you mean|much detail|deep|detailed|is (?:it|this|that) in)\b/,
  /^(?:repeat|rephrase|clarify|explain)\b(?: (?:it|this|that|again|please|the question|the))/,
  /^(?:say|read) (?:it|that|this|the question)(?: \w+)? again\b/,
  /^(?:come again|pardon|sorry|what)$/,
  /^i (?:have|had|got|ve got) (?:a|one|some|another) (?:small |quick )?(?:doubt|question|query)\b/,
  /^i (?:do not|dont|did not|didnt|cannot|cant|could not|couldnt) (?:quite |really )?(?:understand|get|hear|follow|catch) (?:the|this|that|your|you|it|what)\b/,
  /^(?:please )?(?:give|allow) me (?:a|one|some|two|a few)?\s?(?:more )?(?:time|minutes?|moments?|seconds?|secs?)\b/,
  /^(?:one|a) (?:minute|moment|second|sec)(?: please)?$/,
]

const MOVES_ON =
  /^(?:(?:can|could|shall|may) (?:we|i|you) |lets |i (?:want|would like) to )?(?:please )?(?:(?:go|move|proceed|skip|continue|jump)(?: on| ahead)?(?: to| with)?(?: the)? next|next(?: question| one)?(?: please)?$|move on|pass$|skip\b)|\bi (?:really |honestly )?(?:dont|do not) know(?: the answer| this| that| about (?:this|that|it))?$|^no idea$/

/** Said at the end of something short, it still means the whole of it. */
const ENDS_WITH_MOVING_ON = /\bnext question(?: please)?$/
const SHORT = 14

/** Nothing but a wish to hear the question once more. */
const REPEATS =
  /^(?:i (?:did not|didnt|could not|couldnt) (?:hear|catch|get) (?:the question|that|it|you)[\s,.]*)?(?:(?:can|could|would|will) you )?(?:please )?(?:(?:repeat|reread) (?:it|that|this|the question)?|(?:say|read|ask) (?:it|that|this|the question)|come again|pardon)(?: (?:once more|once again|one more time|again|for me|please|to me))*$/

export type Request = 'ask' | 'move_on' | 'repeat' | null

export function requestIn(said: string): Request {
  const words = said.toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9?]+/g, ' ').trim()
  if (!words || words.split(' ').length > MAX_WORDS) return null
  const plain = words.replaceAll('?', '').replace(/\s+/g, ' ').trim()
  const rest = plain.replace(LEAD_IN, '') || plain
  if (MOVES_ON.test(rest) || MOVES_ON.test(plain)) return 'move_on'
  if (ENDS_WITH_MOVING_ON.test(plain) && plain.split(' ').length <= SHORT) return 'move_on'
  if (REPEATS.test(rest)) return 'repeat'
  return words.endsWith('?') || ASKS.some((pattern) => pattern.test(rest)) ? 'ask' : null
}

/** Whether somebody asks for the question once more, or promises it, among other things. */
export const isAboutRepeating = (said: string) =>
  /\brepeat\b|\b(?:say|read|ask|tell)\b.{0,30}\bagain\b|\b(?:did not|didn['’]?t|could not|couldn['’]?t) (?:hear|catch)\b/i.test(
    said,
  )

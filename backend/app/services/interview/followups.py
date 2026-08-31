"""What an answer leads to: the model judges it, and the rules here have the last word."""

import re
from collections.abc import Sequence
from typing import Literal

from app.llm.prompting import load_prompt, untrusted
from app.llm.provider import CallContext, LLMProvider, LLMResult
from app.llm.schemas import FollowupDecision

MAX_FOLLOWUPS = 2
MAX_QUESTIONS_PER_TOPIC = 3  # not counting follow-ups
MAX_CLARIFICATIONS = 2  # per question
LONGEST_SKIP = 40  # words. Somebody who says more than that tried, even if it missed the point
LEVELS = ("L1", "L2", "L3", "L4")
OPENING_LEVEL = "L2"
STRONG_DEPTH = 3
Action = Literal["followup", "harder", "next_topic", "clarify", "skip"]

# These work on lower-case words without punctuation, which is how speech arrives anyway
_ASK = r"(?:(?:can|could|shall|may) (?:you|we|i) |lets |i (?:want|would like) to )?(?:please )?"
_ABOUT = r"(?: (?:to|of|for|about))?(?: (?:the|this|that))?(?: (?:question|one|answer|it))?"
_MOVES_ON = re.compile(
    rf"\b{_ASK}(?:"
    r"(?:go|move|proceed|skip|continue|jump)(?: on| ahead| over)?(?: to| with)?(?: the)? next"
    r"(?: question| one| topic)?"
    r"|(?:the )?next (?:question|one|topic|please)"
    r"|skip(?: this| that| it)?(?: question| one)?"
    r"|move on"
    r"|(?:i )?pass)\b|^next$"
)
_GIVES_UP = re.compile(
    r"\bi (?:really |honestly |actually |just )?(?:dont|do not) (?:know|remember)(?: the answer)?"
    rf"{_ABOUT}\b|\bi (?:cant|cannot|can not) answer{_ABOUT}\b|\b(?:i have )?no idea\b"
)
_ASKS_TO_EXPLAIN = re.compile(
    r"\b(?:(?:can|could) you )?(?:please )?explain(?: it| this| that)?(?: to)?(?: me)?\b"
)
_FILLER = re.compile(
    r"\b(?:actually|ah|alright|and|but|er|hmm|i am|i think|im|ji|just|maybe|no|not sure|now|oh|ok"
    r"|okay|please|so|sorry|thank you|thanks|then|this one|uh|um|umm|well|yeah|yes)\b"
)
MOVED_ON = "The candidate moved on without answering."
# A follow-up that shares this much of its wording with an earlier question asks the same thing
REPEATED_SHARE = 0.7
_QUESTION_WORDS = frozenset(
    "a about an and are as at by can could describe did do does explain for from had has have"
    " if in into is it me of on or so specific specifically tell that the their them this through"
    " to use used using walk was were what which will with would you your".split()
)


async def judge_answer(
    llm: LLMProvider,
    *,
    question: str,
    expected_points: Sequence[str],
    claim: str | None,
    answer: str,
    followups_used: int,
    time_left_s: int,
    asked: Sequence[str],
    context: CallContext,
) -> LLMResult[FollowupDecision]:
    prompt = load_prompt("followup_decide")
    points = "\n".join(f"- {point}" for point in expected_points)
    parts = [
        f"Follow-ups already used on this topic: {followups_used}",
        f"Time left: {time_left_s} seconds",
        untrusted("question", question),
        "Expected points:\n" + untrusted("expected_points", points),
    ]
    if claim:
        parts.append(untrusted("claim", claim))
    if asked:
        # Without these the model asks for what it has already been told
        listed = "\n".join(f"- {earlier}" for earlier in asked)
        parts.append("Questions already asked:\n" + untrusted("questions", listed))
    parts.append(untrusted("answer", answer))
    return await llm.generate_json(
        prompt_id=prompt.id,
        system=prompt.system,
        user="\n\n".join(parts),
        schema=FollowupDecision,
        model_tier="strong",
        temperature=0,
        context=context,
    )


def is_skip(answer: str) -> bool:
    """Whether a message does nothing but give up or ask for the next question.

    Anything else in it, however short, may be an attempt, and is left to the model.
    """
    words = re.sub(r"[^a-z0-9]+", " ", re.sub(r"['\u2019]", "", answer.lower())).strip()
    rest, moves_on = _MOVES_ON.subn(" ", words)
    rest, gives_up = _GIVES_UP.subn(" ", rest)
    if not moves_on and not gives_up:
        return False
    if moves_on:  # by itself, a request to explain is for the model to grant
        rest = _ASKS_TO_EXPLAIN.sub(" ", rest)
    return not _FILLER.sub(" ", rest).strip()


def skipped(expected_points: Sequence[str], claim: str | None) -> FollowupDecision:
    """The judgement of a message that is no answer: the same one, whoever noticed it."""
    return FollowupDecision(
        depth=1,
        specificity="vague",
        claim_supported="unclear" if claim else "na",
        covered_points=[],
        missing_points=list(expected_points),
        next_action="skip",
        followup_question=None,
        reason=MOVED_ON,
    )


def without_repeat(decision: FollowupDecision, asked: Sequence[str]) -> FollowupDecision:
    """Move on rather than ask what was asked before: the prompt says so, but models still do it."""
    if decision.next_action != "followup" or not decision.followup_question:
        return decision
    words = _content_words(decision.followup_question)
    shared = max((len(words & _content_words(earlier)) for earlier in asked), default=0)
    if not words or shared < REPEATED_SHARE * len(words):
        return decision
    return decision.model_copy(update={"next_action": "next_topic", "followup_question": None})


def _content_words(question: str) -> set[str]:
    return set(re.findall(r"\w+", question.lower())) - _QUESTION_WORDS


def decide_action(
    decision: FollowupDecision,
    *,
    followups_used: int,
    questions_on_topic: int,
    difficulty: str,
    clarifications: int = 0,
    answer_words: int = 0,
) -> Action:
    """Apply the hard limits. The model proposes; these rules have the last word."""
    if decision.next_action == "clarify" and clarifications >= MAX_CLARIFICATIONS:
        return "skip"  # still no answer, so there is nothing to grade
    if decision.next_action == "skip" and (
        decision.covered_points or decision.depth > 1 or answer_words > LONGEST_SKIP
    ):
        return "next_topic"  # there was an attempt, and it counts
    if decision.next_action == "followup" and followups_used >= MAX_FOLLOWUPS:
        return "next_topic"
    if decision.next_action == "harder" and (
        difficulty == LEVELS[-1] or questions_on_topic >= MAX_QUESTIONS_PER_TOPIC
    ):
        return "next_topic"
    return decision.next_action


def harder(difficulty: str) -> str:
    return LEVELS[min(LEVELS.index(difficulty) + 1, len(LEVELS) - 1)]


def opening_difficulty(last_difficulty: str, depth: int) -> str:
    """How demanding the first question of the next topic is, after the last answer on this one."""
    if depth == 1:
        return "L1"
    went_deep = depth >= STRONG_DEPTH and last_difficulty in ("L3", "L4")
    return "L3" if went_deep else OPENING_LEVEL

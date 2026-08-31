"""What the interviewer says before a question. Only `reply` comes from a model."""

import re
from collections.abc import Sequence
from typing import Literal

from app.llm.schemas import FollowupDecision
from app.services.interview.followups import Action, content_words
from app.services.interview.questions import spoken

THANKS = ("Thank you.", "Okay, thank you.", "All right, thank you.")
TRANSITIONS = (
    "Let's proceed to the next question.",
    "Let's go to the next question.",
    "Here is the next question.",
)
SKIPPED = "No problem."
LEFT = "Let's leave this one for now."
REWORDED = "Let me put it another way."
TIME_FOR_QUESTION_UP = "Okay, that is our time for this question."
THANKS_TIME_FOR_QUESTION_UP = "Thank you. That is our time for this question."
FAREWELL = "Thank you for talking with me. Your report is being prepared."

# A reply that contains this much of an expected point tells the candidate what to say. Half of it
# is enough if that is several words: models like to give a point away in other words.
GIVEN_AWAY_SHARE = 0.7
HINTED_SHARE = 0.5
MIN_POINT_WORDS = 3
# A reaction to an answer that goes on for longer explains something, most likely the answer
LONGEST_REACTION = 35  # words
KEEPS_THE_ANSWER = (
    "I can't tell you that during the interview, but your report will show it afterwards. "
    "Tell me what you do know about it."
)
# Nor may it say how good an answer was: that would steer the ones that follow
_VERDICT = re.compile(
    r"\b(?:(?:that|this|it|you|answer|explanation)(?:['\u2019]s|['\u2019]re| is| are| was| were)?"
    r"(?: \w+)? (?:correct|incorrect|right(?! now)|wrong|accurate|inaccurate)"
    r"|(?:good|great|excellent|perfect|nice|strong|weak|solid|clear|correct|right|wrong)"
    r" (?:answer|explanation|description|point|job|work|start|thinking|idea)"
    r"|well done|spot on|not quite)\b"
    r"|^(?:yes|no)?[,. ]*(?:correct|incorrect|exactly|perfect|excellent|great|right)[.,!]",
    re.IGNORECASE,
)
_ASKS_FOR_VERDICT = re.compile(
    r"\b(?:is|was|am|isnt|isn['\u2019]t) (?:that|this|it|i|my answer|what i said)(?: \w+)?"
    r" (?:correct|right|wrong|ok|okay|good|fine|enough)\b"
    r"|\b(?:right|correct) or (?:wrong|not)\b"
    r"|\bhow (?:did i|am i|was i|was my|was that)\b"
    r"|\bdid i (?:get|answer|say)\b",
    re.IGNORECASE,
)
KEEPS_THE_VERDICT = (
    "I can't tell you during the interview how an answer was, but your report will show it."
)


def greeting(project_names: Sequence[str], time_limit_s: int) -> str:
    *most, last = project_names or ["your project"]
    names = f"{', '.join(most)} and {last}" if most else last
    minutes = max(1, round(time_limit_s / 60))
    return (
        f"Hello, I am your AI interviewer. We have {minutes} minutes to talk about {names}. "
        "I will ask how it works and why you built it that way. If anything in a question is "
        "unclear, just ask me. Let's begin."
    )


def said_first(
    action: Action,
    reply: str,
    *,
    turn: int,
    out_of_time: bool = False,
    attempted: bool = False,
    asked_too_often: bool = False,
) -> str | None:
    """The reaction to a message. `turn` varies the wording without leaving it to chance."""
    if out_of_time:
        return THANKS_TIME_FOR_QUESTION_UP if attempted else TIME_FOR_QUESTION_UP
    if action == "skip":
        return LEFT if asked_too_often else SKIPPED
    if action == "clarify":
        return reply or REWORDED
    if action == "followup":
        return reply or None
    return reply or _pick(THANKS, turn)


def before_next_question(said: str | None, turn: int) -> str:
    return _join(said, _pick(TRANSITIONS, turn))


def closing(said: str | None, why: Literal["time", "done", "ended"]) -> str:
    reason = {"time": "Our time is up.", "done": "That was the last question.", "ended": None}[why]
    return _join(said, reason, FAREWELL)


def without_answers(
    decision: FollowupDecision, *, question: str, expected_points: Sequence[str], answer: str
) -> FollowupDecision:
    """Drop what tells the candidate what to say, or how they did.

    The prompt forbids both, but models still do it.
    """
    reply = spoken(decision.reply)
    if decision.next_action == "clarify":
        # Nothing has been answered yet, so every point is still open
        if gives_away(reply, expected_points, known=(question, answer)):
            reply = KEEPS_THE_ANSWER
        simpler = decision.followup_question
        if simpler and gives_away(simpler, expected_points, known=(question, answer)):
            simpler = None
            reply = reply or KEEPS_THE_ANSWER
        return decision.model_copy(update={"reply": reply, "followup_question": simpler})
    if _ASKS_FOR_VERDICT.search(answer):
        reply = KEEPS_THE_VERDICT
    elif (
        _VERDICT.search(reply)
        or len(reply.split()) > LONGEST_REACTION
        or gives_away(reply, decision.missing_points, known=(question, answer))
    ):
        reply = ""  # a fixed thank-you takes its place
    return decision.model_copy(update={"reply": reply})


def gives_away(
    text: str, points: Sequence[str], *, known: Sequence[str], hints: bool = True
) -> bool:
    """Whether the text contains most of a point, beyond the words that were said already.

    `hints`: half of it is too much already. That also stops many a harmless explanation, so it is
    for the words of a model that knows the points.
    """
    said = _stems(text)
    old = _stems(" ".join(known))
    for point in points:
        new = _stems(point) - old
        shared = len(new & said)
        hinted = hints and shared >= MIN_POINT_WORDS
        needed = HINTED_SHARE if hinted else GIVEN_AWAY_SHARE
        if len(new) >= MIN_POINT_WORDS and shared >= needed * len(new):
            return True
    return False


def _stems(text: str) -> set[str]:
    """Content words without their endings, so that "caches" is found in "caching".

    Single letters, as in O(n), are left out: they are no words, and would only dilute a match.
    """
    return {
        re.sub(r"(?:ing|ed|es|e|s)$", "", word) if len(word) > 4 else word
        for word in content_words(text)
        if len(word) > 1
    }


def _pick(options: Sequence[str], turn: int) -> str:
    # An answer has every second turn
    return options[turn // 2 % len(options)]


def _join(*parts: str | None) -> str:
    return " ".join(part for part in parts if part)

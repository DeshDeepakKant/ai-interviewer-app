from collections.abc import Sequence
from typing import Literal

from app.llm.prompting import load_prompt, untrusted
from app.llm.provider import CallContext, LLMProvider, LLMResult
from app.llm.schemas import FollowupDecision

MAX_FOLLOWUPS = 2
MAX_QUESTIONS_PER_TOPIC = 3  # not counting follow-ups
LEVELS = ("L1", "L2", "L3", "L4")
Action = Literal["followup", "harder", "next_topic"]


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


def decide_action(
    decision: FollowupDecision, *, followups_used: int, questions_on_topic: int, difficulty: str
) -> Action:
    """Apply the hard limits. The model proposes; these rules have the last word."""
    if decision.next_action == "followup" and followups_used >= MAX_FOLLOWUPS:
        return "next_topic"
    if decision.next_action == "harder" and (
        difficulty == LEVELS[-1] or questions_on_topic >= MAX_QUESTIONS_PER_TOPIC
    ):
        return "next_topic"
    return decision.next_action


def harder(difficulty: str) -> str:
    return LEVELS[min(LEVELS.index(difficulty) + 1, len(LEVELS) - 1)]


def opening_difficulty(last_difficulty: str) -> str:
    """Start each topic easy, one step up if the previous topic went deep."""
    return "L2" if last_difficulty in ("L3", "L4") else "L1"

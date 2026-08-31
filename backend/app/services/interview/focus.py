"""Which rubric dimension the next question is for. Decided in code, so that all get their turn."""

from collections.abc import Sequence

from app.llm.schemas import Dimension

# The dimensions a topic can show something about, the most natural ones first
_ABOUT_A_CLAIM: tuple[Dimension, ...] = (
    "claim_substantiation",
    "code_understanding",
    "design_reasoning",
    "debugging_and_testing",
    "tradeoffs_and_limitations",
)
_ABOUT_CODE: tuple[Dimension, ...] = (
    "code_understanding",
    "design_reasoning",
    "debugging_and_testing",
    "tradeoffs_and_limitations",
)


def choose_focus(*, has_claim: bool, asked: Sequence[str], answered: Sequence[str]) -> Dimension:
    """The dimension with the fewest answers so far, and of those the one asked about least.

    A question that was skipped shows little, so its dimension comes up again, but only after the
    others have had their turn.
    """
    suitable = _ABOUT_A_CLAIM if has_claim else _ABOUT_CODE
    # min() keeps the first of equals, which is the most natural one
    return min(suitable, key=lambda name: (answered.count(name), asked.count(name)))

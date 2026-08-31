from typing import get_args

from app.llm.schemas import Dimension
from app.services.interview.focus import choose_focus

ALL = set(get_args(Dimension))


def interview(*topics: str, skipped: tuple[int, ...] = ()) -> list[str]:
    """The focus of each question, for topics that are a claim or code."""
    asked: list[str] = []
    answered: list[str] = []
    for number, topic in enumerate(topics):
        focus = choose_focus(has_claim=topic == "claim", asked=asked, answered=answered)
        asked.append(focus)
        if number not in skipped:
            answered.append(focus)
    return asked


def test_five_answers_touch_all_five_dimensions() -> None:
    for claims in range(1, 6):
        assert set(interview(*["claim"] * claims, *["code"] * (5 - claims))) == ALL


def test_a_claim_is_first_asked_to_be_substantiated() -> None:
    assert interview("claim", "claim", "code")[:2] == ["claim_substantiation", "code_understanding"]


def test_only_a_claim_can_be_substantiated() -> None:
    assert set(interview(*["code"] * 8)) == ALL - {"claim_substantiation"}


def test_a_skipped_dimension_comes_up_again_after_the_others() -> None:
    asked = interview(*["claim"] * 6, skipped=(0,))
    assert set(asked[:5]) == ALL
    assert asked[5] == asked[0]

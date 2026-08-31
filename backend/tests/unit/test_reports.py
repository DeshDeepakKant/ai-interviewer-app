from datetime import UTC, datetime, timedelta

import pytest

from app.db.models import Interview
from app.services.reports import duration_s, question_reviews
from tests.support.talks import EXPECTED, question, reply, talk


def test_every_question_is_listed_with_its_answer_and_judgement() -> None:
    turns = talk(
        question("code_understanding", "What does Cache do?"),
        reply("followup", "It caches.", depth=1, reason="Too general."),
        question("code_understanding", "Which keys does it use?"),
        reply("harder", "The SHA-256 of the passage.", depth=3, missing_points=[]),
        question("design_reasoning", "Why Redis?"),
    )
    first, second, third = question_reviews(turns)

    assert (first.turn_id, first.answer_turn_id) == (turns[0].id, turns[1].id)
    assert (first.question, first.answer) == ("What does Cache do?", "It caches.")
    assert (first.focus, first.topic, first.difficulty) == ("code_understanding", "Cache", "L2")
    assert (first.outcome, first.level, first.comment) == ("answered", 1, "Too general.")
    assert (first.covered_points, first.missing_points) == (["what it does"], ["why"])
    assert EXPECTED not in first.model_dump_json()

    assert (second.level, second.missing_points) == (3, [])
    assert (third.outcome, third.answer, third.level) == ("unanswered", None, None)
    assert [(r.number, r.followup) for r in (first, second, third)] == [
        (1, False),
        (1, True),
        (2, False),
    ]


def test_a_clarified_question_keeps_its_own_row_and_its_number() -> None:
    turns = talk(
        question(text="What is the invalidation strategy?"),
        reply("clarify", "What does that mean?", reason="Asked for simpler words."),
        question(text="How do old entries leave the cache?"),
        reply("skip", "Skip", reason="Chose to move on."),
        question(text="Why Redis?"),
        reply(),
    )
    clarified, skipped, answered = question_reviews(turns)

    assert (clarified.outcome, clarified.level) == ("clarified", None)
    assert (clarified.covered_points, clarified.missing_points) == ([], [])
    assert clarified.comment == "Asked for simpler words."
    assert (skipped.outcome, skipped.level, skipped.missing_points) == ("skipped", None, ["why"])
    assert answered.outcome == "answered"
    assert [(r.number, r.followup) for r in (clarified, skipped, answered)] == [
        (1, False),
        (1, True),
        (2, False),
    ]


def test_an_answer_that_was_never_judged_is_shown_without_a_judgement() -> None:
    [review] = question_reviews(talk(question(), reply(None)))
    assert (review.outcome, review.level, review.comment) == ("answered", None, None)
    assert (review.covered_points, review.missing_points) == ([], [])


@pytest.mark.parametrize(
    ("started", "ended", "expected"),
    [(None, None, None), (0, None, None), (0, 125, 125), (0, 5000, 900)],
)
def test_the_duration_is_known_at_the_end_and_never_above_the_limit(
    started: int | None, ended: int | None, expected: int | None
) -> None:
    day = datetime(2026, 7, 1, tzinfo=UTC)
    interview = Interview(
        time_limit_s=900,
        started_at=None if started is None else day + timedelta(seconds=started),
        ended_at=None if ended is None else day + timedelta(seconds=ended),
    )
    assert duration_s(interview) == expected

import pytest

from app.llm.schemas import FollowupDecision
from app.services.interview.remarks import (
    KEEPS_THE_ANSWER,
    KEEPS_THE_VERDICT,
    TRANSITIONS,
    before_next_question,
    closing,
    gives_away,
    greeting,
    said_first,
    without_answers,
)
from tests.support.replies import decision

QUESTION = "How does the cache decide which entries to drop?"
POINTS = ["Entries expire after one hour", "Least recently used keys are evicted first"]


@pytest.mark.parametrize(
    ("names", "expected"),
    [
        (["DocChat"], "about DocChat."),
        (["DocChat", "Shop"], "about DocChat and Shop."),
        (["DocChat", "Shop", "Parser"], "about DocChat, Shop and Parser."),
        ([], "about your project."),
    ],
)
def test_the_greeting_says_what_is_coming(names: list[str], expected: str) -> None:
    text = greeting(names, 900)
    assert expected in text
    assert "AI interviewer" in text
    assert "15 minutes" in text
    assert "just ask me" in text


def test_a_reply_comes_before_the_next_question() -> None:
    said = said_first("next_topic", "You mentioned Redis.", turn=1)
    assert (
        before_next_question(said, 1) == "You mentioned Redis. Let's proceed to the next question."
    )
    assert said_first("harder", "You mentioned Redis.", turn=1) == said


def test_wording_varies_but_never_by_chance() -> None:
    first, second = before_next_question("Okay.", 1), before_next_question("Okay.", 3)
    assert first != second
    assert before_next_question("Okay.", 1) == first
    assert {before_next_question(None, turn) for turn in range(1, 9, 2)} == set(TRANSITIONS)


@pytest.mark.parametrize(
    ("action", "options", "expected"),
    [
        ("skip", {}, "No problem."),
        ("skip", {"asked_too_often": True}, "Let's leave this one for now."),
        ("skip", {"out_of_time": True}, "Okay, that is our time for this question."),
        (
            "next_topic",
            {"out_of_time": True, "attempted": True},
            "Thank you. That is our time for this question.",
        ),
        ("next_topic", {}, "Thank you."),  # the model said nothing
        ("clarify", {}, "Let me put it another way."),
        ("followup", {}, None),
    ],
)
def test_what_is_said_without_a_reply(
    action: str, options: dict[str, bool], expected: str | None
) -> None:
    assert said_first(action, "", turn=1, **options) == expected  # type: ignore[arg-type]


def test_closing_words_say_why_it_ends() -> None:
    assert closing("Thank you.", "done").startswith("Thank you. That was the last question.")
    assert closing(None, "time").startswith("Our time is up.")
    assert "last question" not in closing(None, "ended")
    assert all(
        "report is being prepared" in closing(None, why) for why in ("time", "done", "ended")
    )


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Well, the least recently used keys get evicted first.", True),
        ("It evicts the keys that were used least recently.", True),  # in other words
        ("An entry expires after an hour.", True),
        ("To evict means to remove something from a cache.", False),
        ("Yes, I can hear you. Take your time.", False),
        ("", False),
    ],
)
def test_an_expected_point_is_recognised_in_a_reply(text: str, expected: bool) -> None:
    assert gives_away(text, POINTS, known=(QUESTION,)) is expected


def test_words_that_were_said_already_give_nothing_away() -> None:
    answer = "I think the least recently used keys are evicted first"
    assert not gives_away(f"You said {answer}.", POINTS, known=(QUESTION, answer))
    # Too few words are left to tell a point from an ordinary sentence
    assert not gives_away("It uses Redis.", ["It uses Redis"], known=())


def judged(action: str, **parts: object) -> FollowupDecision:
    return FollowupDecision.model_validate(decision(action, missing_points=POINTS) | parts)


def checked(proposed: FollowupDecision, answer: str = "What does it drop?") -> FollowupDecision:
    return without_answers(proposed, question=QUESTION, expected_points=POINTS, answer=answer)


LEAK = "The least recently used keys are evicted first."


def test_a_doubt_is_answered_without_giving_the_answer_away() -> None:
    harmless = judged("clarify", reply="To drop means to `remove`.", followup_question=None)
    assert checked(harmless).reply == "To drop means to remove."

    leaking = checked(judged("clarify", reply=LEAK, followup_question="Which entries go?"))
    assert (leaking.reply, leaking.followup_question) == (KEEPS_THE_ANSWER, "Which entries go?")
    # Points that count as covered are just as secret as long as nothing was answered
    leaking = checked(judged("clarify", reply=LEAK, missing_points=[], followup_question=None))
    assert leaking.reply == KEEPS_THE_ANSWER


def test_simpler_words_may_not_give_the_answer_away_either() -> None:
    simpler = "Why are the least recently used keys evicted first?"
    leaking = checked(judged("clarify", reply="", followup_question=simpler))
    assert (leaking.reply, leaking.followup_question) == (KEEPS_THE_ANSWER, None)


def test_what_an_answer_missed_is_not_told() -> None:
    assert checked(judged("next_topic", reply=LEAK)).reply == ""
    covered = judged("next_topic", reply=LEAK, missing_points=POINTS[:1])
    assert checked(covered).reply == LEAK


@pytest.mark.parametrize(
    "reply",
    [
        # From a real model
        "Yes, that\u2019s correct\u2014it removes the oldest entry by comparing insertion times.",
        "You are right about Redis.",
        "That is not quite it.",
        "Great answer, you named Redis.",
        "Exactly, it uses Redis.",
        "Your explanation was mostly wrong.",
    ],
)
def test_the_interviewer_never_says_how_good_an_answer_was(reply: str) -> None:
    assert checked(judged("next_topic", reply=reply), "Redis.").reply == ""


@pytest.mark.parametrize(
    "answer",
    [
        "It asks Redis first. Is that correct?",
        "it asks redis first is it right or wrong",
        "It asks Redis. How did I do?",
        "It asks Redis, isn\u2019t that right?",
    ],
)
def test_a_request_for_a_verdict_always_gets_the_same_reply(answer: str) -> None:
    named = judged("next_topic", reply="You named Redis.")
    assert checked(named, answer).reply == KEEPS_THE_VERDICT


@pytest.mark.parametrize(
    "reply",
    [
        # From a real model, which nobody had asked to explain anything
        "It finds the entry with the smallest stored timestamp by scanning all items, then deletes "
        "that key before adding the new one. The scan touches every cached item, so the eviction "
        "step runs in linear time relative to the cache size.",
        "It finds the entry by going through every item.",
    ],
)
def test_an_explanation_after_an_answer_is_not_passed_on(reply: str) -> None:
    missed = ["Finding the oldest entry reads every item: O(n)"]
    explains = judged("followup", reply=reply, missing_points=missed)
    assert checked(explains, "It evicts one.").reply == ""


@pytest.mark.parametrize(
    "reply",
    [
        "You mentioned that Redis answers first.",
        "By cost I mean time as well as memory.",
        "I can't tell you right now, but the report shows it.",
        "Thank you, you described how the key is built.",
    ],
)
def test_a_neutral_reaction_is_kept(reply: str) -> None:
    assert checked(judged("next_topic", reply=reply)).reply == reply


@pytest.mark.parametrize(
    ("reply", "caught"),
    [
        (
            "The _evict method looks through the stored items, finds the one with the oldest "
            "timestamp, and removes it from the cache.",
            True,
        ),
        (
            "Cost here refers to the time it takes to find and remove the oldest entry, which is "
            "O(n) because it scans all items.",
            True,
        ),
        ("By evict I mean removing an item from the cache.", False),
        # A known limit: a point in entirely different words is only forbidden by the prompt
        (
            "The _evict method removes the entry that has been in the cache the longest, so the "
            "cache doesn\u2019t exceed its maximum size.",
            False,
        ),
    ],
)
def test_replies_that_real_models_gave_to_a_doubt(reply: str, caught: bool) -> None:
    points = [
        "The cache never grows past `size`",
        "Finding the oldest entry reads every item: O(n)",
    ]
    question = "Why does `set` call `_evict` before it stores a value, and what does that cost?"
    asked = "can you tell me what the evict function does"
    assert gives_away(reply, points, known=(question, asked)) is caught

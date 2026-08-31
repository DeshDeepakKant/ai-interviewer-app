"""Questions and answers of an interview, as the engine stores them."""

from typing import Any
from uuid import uuid4

from app.db.models import Turn
from tests.support.replies import GOOD_ANSWER, decision

EXPECTED = "EXPECTED-POINT-SENTINEL"


def question(focus: str | None = None, text: str = "What does Cache do?", **fields: Any) -> Turn:
    values = {
        "id": uuid4(),
        "role": "interviewer",
        "text": text,
        "focus": focus,
        "topic_id": "t1",
        "topic": "Cache",
        "difficulty": "L2",
        "citations": [{"path": "app/cache.py", "start_line": 1, "end_line": 3}],
        "expected_points": [EXPECTED],
        "spoken": False,
    }
    return Turn(**(values | fields))


def reply(action: str | None = "next_topic", text: str = GOOD_ANSWER, **judged: Any) -> Turn:
    """A candidate's turn. `action` is what the engine did next; None: it was never judged."""
    return Turn(
        id=uuid4(),
        role="candidate",
        text=text,
        topic_id="t1",
        topic="Cache",
        difficulty="L2",
        spoken=False,
        followup_json=decision("next_topic", **judged) | {"action_taken": action}
        if action
        else None,
    )


def talk(*turns: Turn) -> list[Turn]:
    for idx, turn in enumerate(turns):
        turn.idx = idx
    return list(turns)

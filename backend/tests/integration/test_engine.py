from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from langchain_core.runnables import RunnableConfig
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine

from app.core.config import EMBED_DIM
from app.db.models import Interview, Turn, User
from app.db.session import create_session_factory
from app.llm.demo import DEMO_REPLIES
from app.llm.fake import FakeEmbeddingProvider, FakeLLMProvider
from app.llm.provider import EmbedTask, LLMError
from app.llm.recorder import DbCallRecorder
from app.runtime import Runtime
from app.services.interview.checkpoints import open_checkpointer
from app.services.interview.engine import InterviewEngine, State, Step
from tests.support.replies import GOOD_ANSWER, decision, interview_replies
from tests.support.seed import seed_project

EMAIL = "asha@example.com"


class Clock:
    def __init__(self) -> None:
        self.now = datetime(2026, 7, 27, 20, tzinfo=UTC)

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
async def checkpointer(runtime: Runtime) -> AsyncIterator[Any]:
    async with open_checkpointer(runtime.settings.database_url) as saver:
        yield saver


@pytest.fixture
async def interview_id(session: AsyncSession) -> UUID:
    session.add(User(email=EMAIL, password_hash="x"))
    await session.commit()
    seeded = await seed_project(session, EMAIL)
    user_id = (await session.scalars(select(User.id))).one()
    interview = Interview(
        candidate_id=user_id,
        mode="interview",
        time_limit_s=900,
        token_budget=1_000_000,
        project_ids=[seeded.project_id],
        project_names=["DocChat"],
    )
    session.add(interview)
    await session.commit()
    return interview.id


@pytest.fixture
def make_engine(runtime: Runtime, checkpointer: Any) -> Callable[..., InterviewEngine]:
    def factory(llm: Any, clock: Clock | None = None) -> InterviewEngine:
        return InterviewEngine(replace(runtime, llm=llm), checkpointer, clock or Clock())

    return factory


async def reply(engine: InterviewEngine, interview_id: UUID, step: Step) -> Step:
    assert step.question is not None
    return await engine.answer(interview_id, step.question["turn_id"], GOOD_ANSWER)


async def turns(session: AsyncSession, interview_id: UUID) -> list[Turn]:
    query = select(Turn).where(Turn.interview_id == interview_id).order_by(Turn.idx)
    return list(await session.scalars(query))


async def test_a_scripted_six_answer_interview_reaches_the_end(
    make_engine: Callable[..., InterviewEngine], interview_id: UUID, session: AsyncSession
) -> None:
    script = ["followup", "harder", "next_topic", "next_topic", "followup", "next_topic"]
    engine = make_engine(FakeLLMProvider(interview_replies(*script)))
    step = await engine.resume(interview_id)
    levels = []
    while not step.ended:
        assert step.question is not None
        levels.append((step.question["topic"], step.question["difficulty"]))
        step = await reply(engine, interview_id, step)

    claim, search, chunker = (
        "Caches embeddings in Redis",
        "search in search.py",
        "chunker in chunker.py",
    )
    assert levels == [
        (claim, "L2"),
        (claim, "L2"),  # the follow-up
        (claim, "L3"),
        (search, "L2"),
        (chunker, "L2"),
        (chunker, "L2"),
    ]

    saved = await turns(session, interview_id)
    assert [turn.role for turn in saved] == ["interviewer", "candidate"] * 6
    assert [turn.idx for turn in saved] == list(range(12))
    assert [turn.focus for turn in saved] == [
        "claim_substantiation",
        None,
        "claim_substantiation",  # a follow-up is for the same dimension
        None,
        "code_understanding",
        None,
        "design_reasoning",
        None,
        "debugging_and_testing",
        None,
        "debugging_and_testing",
        None,
    ]
    assert saved[2].text == "Can you say more?"
    assert saved[2].citations == saved[0].citations
    assert saved[1].followup_json is not None
    assert saved[1].followup_json["action_taken"] == "followup"
    interview = await session.get_one(Interview, interview_id)
    assert (interview.status, interview.topics_covered) == ("scoring", 3)


async def say(engine: InterviewEngine, interview_id: UUID, step: Step, text: str) -> Step:
    assert step.question is not None
    return await engine.answer(interview_id, step.question["turn_id"], text)


def clarification(text: str) -> dict[str, Any]:
    return decision("clarify", depth=1, covered_points=[], followup_question=text)


async def test_asking_what_a_question_means_costs_nothing(
    make_engine: Callable[..., InterviewEngine], interview_id: UUID, session: AsyncSession
) -> None:
    judgements = [
        clarification("How do you `store` it?"),
        *(decision("followup", followup_question=f"What about case {n}?") for n in range(3)),
    ]
    llm = FakeLLMProvider(dict(DEMO_REPLIES) | {"followup_decide": judgements})
    engine = make_engine(llm)
    first = await engine.resume(interview_id)
    again = await say(engine, interview_id, first, "yeah i can answer you")

    assert first.question and again.question
    assert again.feedback is None
    assert again.question["text"] == "How do you store it?"
    assert again.question["followup"] is True
    for key in ("citations", "expected_points", "topic", "difficulty", "focus"):
        assert again.question[key] == first.question[key]  # type: ignore[literal-required]

    # Both follow-ups are still available
    second = await say(engine, interview_id, again, GOOD_ANSWER)
    third = await say(engine, interview_id, second, GOOD_ANSWER)
    fourth = await say(engine, interview_id, third, GOOD_ANSWER)
    actions = [
        t.followup_json["action_taken"]
        for t in await turns(session, interview_id)
        if t.followup_json
    ]
    assert actions == ["clarify", "followup", "followup", "next_topic"]
    assert fourth.question
    assert fourth.question["topic"] != first.question["topic"]
    assert fourth.question["followup"] is False


async def test_a_followup_that_repeats_the_topic_s_question_is_not_asked(
    make_engine: Callable[..., InterviewEngine], interview_id: UUID
) -> None:
    llm = FakeLLMProvider(interview_replies("followup"))  # always the same follow-up
    engine = make_engine(llm)
    first = await engine.resume(interview_id)
    second = await reply(engine, interview_id, first)
    third = await reply(engine, interview_id, second)

    assert first.question and second.question and third.question
    assert second.question["followup"] is True
    assert third.question["topic"] != first.question["topic"]
    # On another topic the same words ask something new
    fourth = await reply(engine, interview_id, third)
    assert fourth.question
    assert fourth.question["followup"] is True


SKIPPED = {
    "depth": 1,
    "specificity": "vague",
    "claim_supported": "unclear",
    "covered_points": [],
    "next_action": "skip",
    "followup_question": None,
    "reason": "The candidate moved on without answering.",
    "action_taken": "skip",
}


async def test_the_third_clarification_of_a_question_is_a_skip(
    make_engine: Callable[..., InterviewEngine], interview_id: UUID, session: AsyncSession
) -> None:
    judgements = [clarification(f"Simpler, version {n}") for n in range(1, 5)]
    engine = make_engine(FakeLLMProvider(dict(DEMO_REPLIES) | {"followup_decide": judgements}))
    step = await engine.resume(interview_id)
    assert step.question
    expected_points = step.question["expected_points"]
    topics = []
    for _ in range(4):
        assert step.question
        topics.append(step.question["topic"])
        step = await say(engine, interview_id, step, "hello can you hear me")
    assert topics[0] == topics[1] == topics[2] != topics[3]
    # Asking what is meant is never graded, however often
    third = (await turns(session, interview_id))[5]
    assert third.followup_json == SKIPPED | {"missing_points": expected_points}
    assert step.question
    assert step.question["text"] == "Simpler, version 4"  # each question has its own two


async def test_a_skip_moves_on_without_asking_the_model(
    make_engine: Callable[..., InterviewEngine], interview_id: UUID, session: AsyncSession
) -> None:
    llm = FakeLLMProvider(interview_replies("next_topic"))
    engine = make_engine(llm)
    first = await engine.resume(interview_id)
    second = await say(engine, interview_id, first, "I don't know. Next question please.")

    assert [call.prompt_id for call in llm.calls] == ["question_gen", "question_gen"]
    assert first.question and second.question
    assert second.question["topic"] != first.question["topic"]
    assert second.question["focus"] != first.question["focus"]
    assert second.question["difficulty"] == "L1"
    answer = (await turns(session, interview_id))[1]
    assert answer.followup_json == SKIPPED | {"missing_points": first.question["expected_points"]}
    assert (await session.get_one(Interview, interview_id)).topics_covered == 1


class Older(InterviewEngine):
    """The engine before it knew about focus and clarifications."""

    async def _plan(self, state: State, config: RunnableConfig) -> State:
        return self._forget(await super()._plan(state, config))

    async def _ask(self, state: State, config: RunnableConfig) -> State:
        return self._forget(await super()._ask(state, config))

    @staticmethod
    def _forget(state: State) -> State:
        for key in ("clarifications", "focus_asked", "focus_answered"):
            state.pop(key, None)  # type: ignore[misc]
        if question := state.get("question"):
            del question["focus"], question["followup"]  # type: ignore[misc]
        return state


async def test_an_interview_from_before_focus_and_clarifications_goes_on(
    runtime: Runtime,
    checkpointer: Any,
    make_engine: Callable[..., InterviewEngine],
    interview_id: UUID,
) -> None:
    judgements = [clarification("In short?"), decision("followup"), decision("harder")]
    llm = FakeLLMProvider(dict(DEMO_REPLIES) | {"followup_decide": judgements})
    await Older(replace(runtime, llm=llm), checkpointer, Clock()).resume(interview_id)

    engine = make_engine(llm)
    step = await engine.resume(interview_id)
    asked = []
    for _ in range(3):
        assert step.question
        asked.append((step.question["focus"], step.question["followup"]))
        step = await reply(engine, interview_id, step)
    assert asked == [(None, False), (None, True), (None, True)]
    assert step.question
    assert (step.question["focus"], step.question["followup"]) == ("claim_substantiation", False)


async def test_a_restarted_server_continues_from_the_same_question(
    make_engine: Callable[..., InterviewEngine], interview_id: UUID, session: AsyncSession
) -> None:
    before = make_engine(FakeLLMProvider(interview_replies("next_topic")))
    step = await reply(before, interview_id, await before.resume(interview_id))

    llm = FakeLLMProvider(interview_replies("next_topic"))
    resumed = await make_engine(llm).resume(interview_id)
    assert resumed.question == step.question
    assert llm.calls == []  # nothing was generated again
    assert len(await turns(session, interview_id)) == 3


async def test_a_late_duplicate_answer_is_ignored(
    make_engine: Callable[..., InterviewEngine], interview_id: UUID, session: AsyncSession
) -> None:
    engine = make_engine(FakeLLMProvider(interview_replies("next_topic")))
    first = await engine.resume(interview_id)
    second = await reply(engine, interview_id, first)
    again = await reply(engine, interview_id, first)
    assert again.question == second.question
    assert len(await turns(session, interview_id)) == 3


async def test_the_interview_ends_when_time_is_up(
    make_engine: Callable[..., InterviewEngine], interview_id: UUID
) -> None:
    clock = Clock()
    engine = make_engine(FakeLLMProvider(interview_replies("harder")), clock)
    step = await engine.resume(interview_id)
    clock.now += timedelta(seconds=890)
    assert (await reply(engine, interview_id, step)).ended


async def test_the_interview_ends_when_the_token_budget_is_spent(
    make_engine: Callable[..., InterviewEngine], interview_id: UUID, session: AsyncSession
) -> None:
    interview = await session.get_one(Interview, interview_id)
    interview.token_budget = 1
    await session.commit()
    engine = make_engine(FakeLLMProvider(interview_replies("harder")))
    assert (await reply(engine, interview_id, await engine.resume(interview_id))).ended


async def test_topics_without_a_grounded_question_are_skipped(
    make_engine: Callable[..., InterviewEngine], interview_id: UUID, session: AsyncSession
) -> None:
    bad = {
        "question": "Why?",
        "citations": [{"path": "made/up.py", "start_line": 1, "end_line": 2}],
        "difficulty": "L1",
        "intent": "i",
        "expected_points": [],
    }
    engine = make_engine(FakeLLMProvider({"question_gen": [bad]}))
    assert (await engine.resume(interview_id)).ended
    assert await turns(session, interview_id) == []


class Flaky(FakeLLMProvider):
    """Fails on one prompt while `down` is set."""

    down = True

    async def generate_json(self, **kwargs: Any) -> Any:
        if self.down and kwargs["prompt_id"] == "followup_decide":
            raise LLMError("503")
        return await super().generate_json(**kwargs)


async def test_an_answer_survives_an_ai_outage(
    make_engine: Callable[..., InterviewEngine], interview_id: UUID, session: AsyncSession
) -> None:
    llm = Flaky(interview_replies("next_topic"))
    engine = make_engine(llm)
    first = await engine.resume(interview_id)
    with pytest.raises(LLMError):
        await reply(engine, interview_id, first)
    assert (await turns(session, interview_id))[1].text == GOOD_ANSWER

    llm.down = False
    second = await reply(engine, interview_id, first)
    assert second.question is not None
    assert second.question["turn_id"] != first.question["turn_id"]  # type: ignore[index]
    assert [turn.role for turn in await turns(session, interview_id)] == [
        "interviewer",
        "candidate",
        "interviewer",
    ]


async def test_ending_works_during_an_ai_outage(
    make_engine: Callable[..., InterviewEngine], interview_id: UUID, session: AsyncSession
) -> None:
    engine = make_engine(Flaky(interview_replies("next_topic")))
    with pytest.raises(LLMError):
        await reply(engine, interview_id, await engine.resume(interview_id))
    assert (await engine.end(interview_id)).ended
    assert (await session.get_one(Interview, interview_id)).status == "scoring"


@pytest.mark.parametrize("started", [False, True])
async def test_ending_asks_the_model_for_nothing(
    make_engine: Callable[..., InterviewEngine],
    interview_id: UUID,
    session: AsyncSession,
    started: bool,
) -> None:
    """Neither for a first question, nor for a step that failed earlier."""
    if started:
        engine = make_engine(Flaky(interview_replies("next_topic")))
        with pytest.raises(LLMError):
            await reply(engine, interview_id, await engine.resume(interview_id))
    unused = FakeLLMProvider({})
    assert (await make_engine(unused).end(interview_id)).ended
    assert unused.calls == []
    interview = await session.get_one(Interview, interview_id)
    assert interview.status == "scoring"
    assert interview.started_at and interview.ended_at


@pytest.fixture
async def one_connection(runtime: Runtime) -> AsyncIterator[AsyncEngine]:
    """A pool in which nobody may keep a connection while somebody else needs one."""
    engine = create_async_engine(
        runtime.settings.database_url, pool_size=1, max_overflow=0, pool_timeout=1
    )
    yield engine
    await engine.dispose()


async def test_no_connection_is_held_while_a_model_answers(
    runtime: Runtime, checkpointer: Any, interview_id: UUID, one_connection: AsyncEngine
) -> None:
    calls: list[tuple[str, int]] = []

    class Model(FakeLLMProvider):
        async def generate_json(self, **kwargs: Any) -> Any:
            calls.append((kwargs["prompt_id"], one_connection.pool.checkedout()))  # type: ignore[attr-defined]
            return await super().generate_json(**kwargs)

    class Embeddings(FakeEmbeddingProvider):
        async def embed(self, texts: Sequence[str], task: EmbedTask) -> list[list[float]]:
            calls.append(("embed", one_connection.pool.checkedout()))  # type: ignore[attr-defined]
            return await super().embed(texts, task)

    sessions = create_session_factory(one_connection)
    llm = Model(interview_replies("followup", "harder", "next_topic"), DbCallRecorder(sessions))
    watched = replace(runtime, session_factory=sessions, llm=llm, embeddings=Embeddings(EMBED_DIM))
    engine = InterviewEngine(watched, checkpointer, Clock())
    step = await engine.resume(interview_id)
    while not step.ended:
        step = await reply(engine, interview_id, step)

    assert set(calls) == {("question_gen", 0), ("embed", 0), ("followup_decide", 0)}

"""The interview as a LangGraph state machine, checkpointed to Postgres after every step.

    plan -> ask -> await_answer -> evaluate -+-> follow_up -> await_answer   (or a clarification)
             ^                               +-> ask   (harder question, or next topic)
             +-------------------------------+-> wrap  (topics, time or budget used up)

`await_answer` pauses the graph, so an interview can wait for minutes, survive a dropped
connection or a restarted server, and continue from the same question.

Writing a question takes seconds, so what the interviewer says before it is passed on as soon as
it is known (`OnRemark`). It is stored with the question as well.
"""

import logging
import uuid
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal, TypedDict, cast
from uuid import UUID

from langchain_core.runnables import RunnableConfig
from langgraph.checkpoint.base import BaseCheckpointSaver
from langgraph.config import get_stream_writer
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt
from sqlalchemy import Select, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Interview, Turn
from app.llm.provider import CallContext, LLMError
from app.llm.schemas import FollowupDecision
from app.runtime import Runtime
from app.services.interview.focus import choose_focus
from app.services.interview.followups import (
    MOVED_ON,
    OPENING_LEVEL,
    OUT_OF_TIME,
    decide_action,
    harder,
    is_skip,
    judge_answer,
    opening_difficulty,
    reply_to_doubt,
    skipped,
    without_repeat,
)
from app.services.interview.inputs import load_project_inputs
from app.services.interview.planner import Topic, plan_topics
from app.services.interview.questions import (
    cited_code,
    generate_question,
    relevant_chunks,
    spoken,
)
from app.services.interview.remarks import (
    before_next_question,
    closing,
    gives_away,
    greeting,
    said_first,
    without_answers,
)

logger = logging.getLogger(__name__)

# With less time than this, another question could not be answered properly
MIN_TIME_FOR_QUESTION_S = 30
WAITING = ("await_answer",)  # what comes next in a graph that is paused for the candidate
# How long a question is meant to take: the time divided among the topics, within these limits
SHORTEST_S, LONGEST_S = 120, 300
DEFAULT_TIME_S = 180  # in an interview that began before questions had a time
OnRemark = Callable[[str], Awaitable[None]]


class Question(TypedDict):
    turn_id: str
    text: str
    citations: list[dict[str, Any]]
    expected_points: list[str]
    topic: str
    difficulty: str
    focus: str | None  # the rubric dimension it is for
    followup: bool  # about the same lines as the question before it
    remark: str | None  # what the interviewer says first
    time_s: int  # how long it is meant to take


class Reply(TypedDict):
    """What resumes the graph: an answer, or the end of the interview."""

    type: Literal["answer", "end"]
    text: str
    spoken: bool
    stt_confidence: float | None
    out_of_time: bool  # added later, so read it with .get()


class Feedback(TypedDict):
    turn_id: str
    covered_points: list[str]
    missing_points: list[str]


class State(TypedDict, total=False):
    """JSON-compatible only, so checkpoints stay readable across code changes.

    An interview that began before a key was added goes on without it: read those with .get().
    """

    topics: list[Topic]
    position: int
    difficulty: str
    questions_on_topic: int
    followups_used: int
    clarifications: int  # of the current question. Added later, like the two below
    focus_asked: list[str]  # the dimension of every question, follow-ups left out
    focus_answered: list[str]  # the dimension of every answer
    turn_count: int
    tokens_used: int
    topics_covered: int
    question: Question | None
    reply: Reply | None
    feedback: Feedback | None
    followup_text: str | None  # None: the question stays as it is
    remark: str | None  # to say before the next question, or before the closing words
    time_s: int  # for each question
    next_step: Literal["ask", "follow_up", "wrap"]


@dataclass(frozen=True)
class Step:
    """Where the interview stands after the engine has run as far as it can."""

    question: Question | None
    feedback: Feedback | None
    ended: bool
    remark: str | None = None  # the closing words, if this step ended the interview


def time_left_s(interview: Interview, now: datetime) -> int:
    if interview.started_at is None:
        return interview.time_limit_s
    elapsed = (now - interview.started_at).total_seconds()
    return max(0, round(interview.time_limit_s - elapsed))


class InterviewEngine:
    def __init__(
        self,
        runtime: Runtime,
        checkpointer: BaseCheckpointSaver[Any],
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._runtime = runtime
        self._now = now
        graph = StateGraph(State)
        graph.add_node("plan", self._plan)
        graph.add_node("ask", self._ask)
        graph.add_node("await_answer", self._await_answer)
        graph.add_node("evaluate", self._evaluate)
        graph.add_node("follow_up", self._follow_up)
        graph.add_node("wrap", self._wrap)
        graph.add_edge(START, "plan")
        graph.add_edge("plan", "ask")
        graph.add_conditional_edges("ask", self._after_ask, ["await_answer", "wrap"])
        graph.add_edge("await_answer", "evaluate")
        graph.add_conditional_edges(
            "evaluate", lambda state: state["next_step"], ["ask", "follow_up", "wrap"]
        )
        graph.add_edge("follow_up", "await_answer")
        graph.add_edge("wrap", END)
        self._graph = graph.compile(checkpointer=checkpointer)

    async def resume(self, interview_id: UUID, on_remark: OnRemark | None = None) -> Step:
        """Start the interview, or pick it up wherever it stopped."""
        return await self._run(interview_id, None, on_remark)

    async def answer(
        self,
        interview_id: UUID,
        turn_id: str,
        text: str,
        *,
        spoken: bool = False,
        stt_confidence: float | None = None,
        out_of_time: bool = False,
        on_remark: OnRemark | None = None,
    ) -> Step:
        """Answer the question `turn_id`. Answers to any other question are ignored.

        `out_of_time`: the time for the question ran out, so the interview moves on, whatever the
        text says. It may be empty then.
        """
        step = await self._run(interview_id, None, on_remark)
        if step.question is None or step.question["turn_id"] != turn_id:
            return step
        reply = Reply(
            type="answer",
            text=text,
            spoken=spoken,
            stt_confidence=stt_confidence,
            out_of_time=out_of_time,
        )
        return await self._run(interview_id, reply, on_remark)

    async def end(self, interview_id: UUID) -> Step:
        """End now, without the model: it may be slow, failing or out of budget."""
        snapshot = await self._graph.aget_state(_config(interview_id))
        if snapshot.next == WAITING:
            reply = Reply(type="end", text="", spoken=False, stt_confidence=None, out_of_time=False)
            return await self._run(interview_id, reply)
        # Not started, or stopped at a failed node: running the graph would ask the model again
        async with self._runtime.session_factory() as session:
            await self._close(session, await session.get_one(Interview, interview_id))
        return Step(question=None, feedback=None, ended=True, remark=closing(None, "ended"))

    async def _run(
        self, interview_id: UUID, reply: Reply | None, on_remark: OnRemark | None = None
    ) -> Step:
        config = _config(interview_id)
        snapshot = await self._graph.aget_state(config)
        waiting = snapshot.next == WAITING
        ended_before = bool(snapshot.values) and not snapshot.next
        if waiting and reply is not None:
            await self._advance(Command(resume=reply), config, on_remark)
        elif not snapshot.values:
            await self._advance({"turn_count": 0}, config, on_remark)
        elif snapshot.next and not waiting:
            # A node failed last time, for example because the LLM was down: run it again
            await self._advance(None, config, on_remark)
        snapshot = await self._graph.aget_state(config)
        state = cast(State, snapshot.values)
        question = state.get("question") if snapshot.next else None
        ended = not snapshot.next
        return Step(
            question=_complete(question) if question else None,
            feedback=state.get("feedback"),
            ended=ended,
            remark=state.get("remark") if ended and not ended_before else None,
        )

    async def _advance(
        self, start: Any, config: RunnableConfig, on_remark: OnRemark | None
    ) -> None:
        """Run the graph until it waits or ends, passing on what is said on the way."""
        async for remark in self._graph.astream(
            start, config, stream_mode="custom", durability="sync"
        ):
            if on_remark:
                await on_remark(cast(str, remark))

    # --- nodes. Each may run again after a crash, so every write is idempotent. None keeps a
    # transaction open while a model answers: that takes minutes at worst, and the pool is small.

    async def _plan(self, state: State, config: RunnableConfig) -> State:
        async with self._runtime.session_factory() as session:
            interview = await self._interview(session, config)
            projects = await load_project_inputs(session, interview.project_ids)
            topics = plan_topics(projects, interview.time_limit_s)
            interview.topic_plan = [dict(topic) for topic in topics]
            interview.started_at = interview.started_at or self._now()
            interview.status = "active"
            hello = greeting(interview.project_names, interview.time_limit_s)
            time_s = round(interview.time_limit_s / max(1, len(topics)))
            await session.commit()
        get_stream_writer()(hello)
        return State(
            topics=topics,
            position=0,
            difficulty=OPENING_LEVEL,
            questions_on_topic=0,
            followups_used=0,
            clarifications=0,
            focus_asked=[],
            focus_answered=[],
            turn_count=0,
            tokens_used=0,
            topics_covered=0,
            remark=hello,
            time_s=min(max(time_s, SHORTEST_S), LONGEST_S),
        )

    async def _ask(self, state: State, config: RunnableConfig) -> State:
        """Ask about the current topic. Topics without a groundable question are skipped."""
        async with self._runtime.session_factory() as session:
            interview = await self._interview(session, config)
            turns = await session.scalars(_turns(interview.id, "interviewer"))
            previous = _different(turn.text for turn in turns)
            position, difficulty = state["position"], state["difficulty"]
            on_topic, tokens = state["questions_on_topic"], state["tokens_used"]
            focus_asked = state.get("focus_asked", [])
            while position < len(state["topics"]) and self._may_continue(interview, tokens):
                topic = state["topics"][position]
                focus = choose_focus(
                    has_claim=topic["claim"] is not None,
                    asked=focus_asked,
                    answered=state.get("focus_answered", []),
                )
                chunks = await relevant_chunks(session, self._runtime.embeddings, topic)
                await session.commit()
                asked = await generate_question(
                    self._runtime.llm,
                    topic,
                    focus,
                    difficulty,
                    chunks,
                    previous,
                    CallContext(interview_id=interview.id),
                )
                if asked is None:
                    position, on_topic, difficulty = position + 1, 0, OPENING_LEVEL
                    continue
                question = Question(
                    turn_id=str(_turn_id(interview.id, state["turn_count"])),
                    text=asked.question.question,
                    citations=[citation.model_dump() for citation in asked.question.citations],
                    expected_points=asked.question.expected_points,
                    topic=topic["title"],
                    difficulty=difficulty,
                    focus=focus,
                    followup=False,
                    remark=state.get("remark"),
                    time_s=state.get("time_s", DEFAULT_TIME_S),
                )
                await self._save_question(session, interview.id, state, question, topic["id"])
                return State(
                    question=question,
                    position=position,
                    difficulty=difficulty,
                    questions_on_topic=on_topic + 1,
                    followups_used=state["followups_used"] if on_topic else 0,
                    clarifications=0,
                    focus_asked=[*focus_asked, focus],
                    turn_count=state["turn_count"] + 1,
                    tokens_used=tokens + asked.tokens,
                    remark=None,
                )
        # Whatever was said before the question that did not come has been said already
        return State(question=None, position=position, tokens_used=tokens, remark=None)

    def _after_ask(self, state: State) -> str:
        return "await_answer" if state["question"] else "wrap"

    def _await_answer(self, state: State) -> State:
        question = state["question"]
        assert question is not None  # noqa: S101  routing guarantees it
        return State(reply=interrupt({"turn_id": question["turn_id"]}))

    async def _evaluate(self, state: State, config: RunnableConfig) -> State:
        question, reply = state["question"], state["reply"]
        assert question is not None and reply is not None  # noqa: S101  routing guarantees it
        if reply["type"] == "end":
            return State(next_step="wrap", feedback=None, remark=None)
        out_of_time = reply.get("out_of_time", False)
        topic = state["topics"][state["position"]]
        async with self._runtime.session_factory() as session:
            interview = await self._interview(session, config)
            turn = {
                "id": _turn_id(interview.id, state["turn_count"]),
                "interview_id": interview.id,
                "idx": state["turn_count"],
                "role": "candidate",
                "text": reply["text"],
                "topic_id": topic["id"],
                "topic": topic["title"],
                "difficulty": question["difficulty"],
                "spoken": reply["spoken"],
                "stt_confidence": reply["stt_confidence"],
            }
            # Saved before judging, so an answer is never lost to a failed LLM call
            await session.execute(insert(Turn).values(**turn).on_conflict_do_nothing())
            await session.commit()

            decision, tokens = await self._judge(session, interview, state, topic, reply)
            proposed = decision.next_action
            action = decide_action(
                decision,
                followups_used=state["followups_used"],
                questions_on_topic=state["questions_on_topic"],
                difficulty=state["difficulty"],
                clarifications=state.get("clarifications", 0),
                answer_words=len(reply["text"].split()),
                out_of_time=out_of_time,
            )
            if action == "skip":
                reason = OUT_OF_TIME if out_of_time else MOVED_ON
                decision = skipped(question["expected_points"], topic["claim"], reason)
            saved = await session.get_one(Turn, turn["id"])
            saved.followup_json = decision.model_dump() | {"action_taken": action}

            update = State(turn_count=state["turn_count"] + 1, tokens_used=tokens)
            update["followup_text"] = None
            said = said_first(
                action,
                decision.reply,
                turn=state["turn_count"],
                out_of_time=out_of_time,
                attempted=action != "skip",
                asked_too_often=proposed == "clarify",
            )
            # Somebody who only asked what was meant has not answered yet
            update["feedback"] = None
            if action != "clarify":
                update["feedback"] = Feedback(
                    turn_id=question["turn_id"],
                    covered_points=decision.covered_points,
                    missing_points=decision.missing_points,
                )
            focus = question.get("focus")
            if focus and action not in ("clarify", "skip"):
                update["focus_answered"] = [*state.get("focus_answered", []), focus]

            out_of_budget = not self._may_continue(interview, tokens)
            if action in ("next_topic", "skip") or out_of_budget:
                covered = state["topics_covered"] + 1
                interview.topics_covered = covered
                update["topics_covered"] = covered
                update["position"] = state["position"] + 1
                update["questions_on_topic"] = 0
                update["followups_used"] = 0
                update["difficulty"] = opening_difficulty(state["difficulty"], decision.depth)
                last = update["position"] >= len(state["topics"])
                update["next_step"] = "wrap" if last or out_of_budget else "ask"
            elif action == "harder":
                update["difficulty"] = harder(state["difficulty"])
                update["next_step"] = "ask"
            else:
                clarified = state.get("clarifications", 0) + 1 if action == "clarify" else 0
                update["clarifications"] = clarified
                update["followup_text"] = spoken(decision.followup_question or "") or None
                update["next_step"] = "follow_up"
            asks_next = update["next_step"] == "ask"
            if asks_next:
                said = before_next_question(said, state["turn_count"])
            update["remark"] = said
            await session.commit()
        if asks_next:
            get_stream_writer()(said)
        return update

    async def _judge(
        self,
        session: AsyncSession,
        interview: Interview,
        state: State,
        topic: Topic,
        reply: Reply,
    ) -> tuple[FollowupDecision, int]:
        """The judgement of an answer, and the tokens the interview has used by then."""
        question = state["question"]
        assert question is not None  # noqa: S101  routing guarantees it
        # Nothing to judge, so the next question comes at once
        if not reply["text"].strip() or is_skip(reply["text"]):
            return skipped(question["expected_points"], topic["claim"]), state["tokens_used"]
        turns = list(await session.scalars(_turns(interview.id, "interviewer")))
        code = await cited_code(session, UUID(topic["repo_id"]), question["citations"])
        await session.commit()
        result = await judge_answer(
            self._runtime.llm,
            question=question["text"],
            expected_points=question["expected_points"],
            claim=topic["claim"],
            answer=reply["text"],
            followups_used=state["followups_used"],
            time_left_s=time_left_s(interview, self._now()),
            asked=_different(turn.text for turn in turns),
            context=CallContext(interview_id=interview.id),
            code=code,
        )
        decision = without_repeat(
            result.data, [turn.text for turn in turns if turn.topic == question["topic"]]
        )
        decision = without_answers(
            decision,
            question=question["text"],
            expected_points=question["expected_points"],
            answer=reply["text"],
        )
        tokens = state["tokens_used"] + result.tokens_in + result.tokens_out
        if decision.next_action != "clarify" or reply.get("out_of_time"):
            return decision, tokens
        decision, more = await self._explain(interview, question, decision, reply["text"])
        return decision, tokens + more

    async def _explain(
        self, interview: Interview, question: Question, decision: FollowupDecision, doubt: str
    ) -> tuple[FollowupDecision, int]:
        """The judgement of a doubt, with a reply from a model that has no answer to give away."""
        try:
            result = await reply_to_doubt(
                self._runtime.llm,
                question=question["text"],
                simpler=decision.followup_question,
                files=[cited["path"] for cited in question["citations"]],
                doubt=doubt,
                context=CallContext(interview_id=interview.id),
            )
        except LLMError:
            # The judgement came with a reply too: less helpful, but no reason to stop
            logger.warning("interview %s: no reply to a doubt", interview.id, exc_info=True)
            return decision, 0
        said, tokens = spoken(result.data.reply), result.tokens_in + result.tokens_out
        known = (question["text"], doubt)
        if gives_away(said, question["expected_points"], known=known, hints=False):
            return decision, tokens
        return decision.model_copy(update={"reply": said}), tokens

    async def _follow_up(self, state: State, config: RunnableConfig) -> State:
        """Ask what came with the judgement, about the same lines of code.

        That is a follow-up. Or, after a doubt, it is the same question again, in simpler words if
        that helps, which uses up no follow-up.
        """
        original = state["question"]
        assert original is not None  # noqa: S101  routing guarantees it
        topic = state["topics"][state["position"]]
        async with self._runtime.session_factory() as session:
            interview = await self._interview(session, config)
            question = Question(
                **_complete(original)
                | {
                    "turn_id": str(_turn_id(interview.id, state["turn_count"])),
                    "text": state["followup_text"] or original["text"],
                    "followup": True,
                    "remark": state.get("remark"),
                }
            )
            await self._save_question(session, interview.id, state, question, topic["id"])
        return State(
            question=question,
            followups_used=state["followups_used"] + (0 if state.get("clarifications") else 1),
            turn_count=state["turn_count"] + 1,
            remark=None,
        )

    async def _wrap(self, state: State, config: RunnableConfig) -> State:
        reply = state.get("reply")
        async with self._runtime.session_factory() as session:
            interview = await self._interview(session, config)
            why: Literal["time", "done", "ended"] = "done"
            if time_left_s(interview, self._now()) < MIN_TIME_FOR_QUESTION_S:
                why = "time"
            elif reply is None or reply["type"] == "end":
                why = "ended"
            await self._close(session, interview)
        return State(question=None, remark=closing(state.get("remark"), why))

    # --- helpers

    async def _close(self, session: AsyncSession, interview: Interview) -> None:
        interview.started_at = interview.started_at or self._now()
        interview.ended_at = interview.ended_at or self._now()
        if interview.status in ("created", "active"):
            interview.status = "scoring"
        await session.commit()

    async def _interview(self, session: AsyncSession, config: RunnableConfig) -> Interview:
        return await session.get_one(Interview, UUID(config["configurable"]["thread_id"]))

    def _may_continue(self, interview: Interview, tokens_used: int) -> bool:
        enough_time = time_left_s(interview, self._now()) >= MIN_TIME_FOR_QUESTION_S
        return enough_time and tokens_used < interview.token_budget

    async def _save_question(
        self,
        session: AsyncSession,
        interview_id: UUID,
        state: State,
        question: Question,
        topic_id: str,
    ) -> None:
        values = {
            "text": question["text"],
            "remark": question["remark"],
            "citations": question["citations"],
            "expected_points": question["expected_points"],
            "topic_id": topic_id,
            "topic": question["topic"],
            "difficulty": question["difficulty"],
            "focus": question["focus"],
        }
        row = insert(Turn).values(
            id=UUID(question["turn_id"]),
            interview_id=interview_id,
            idx=state["turn_count"],
            role="interviewer",
            **values,
        )
        # If the node is being re-run, the newly generated question replaces the unseen one
        await session.execute(row.on_conflict_do_update(index_elements=["id"], set_=values))
        await session.commit()


def _config(interview_id: UUID) -> RunnableConfig:
    return {"configurable": {"thread_id": str(interview_id)}}


def _complete(question: Question) -> Question:
    """A question from a checkpoint, which may be older than the last keys."""
    newer: dict[str, Any] = {
        "focus": None,
        "followup": False,
        "remark": None,
        "time_s": DEFAULT_TIME_S,
    }
    return cast(Question, newer | question)


def _different(questions: Iterable[str]) -> list[str]:
    """Each once: after a doubt, the same question is asked again."""
    return list(dict.fromkeys(questions))


def _turn_id(interview_id: UUID, idx: int) -> UUID:
    """Derived from the position, so re-running a node cannot create a second turn."""
    return uuid.uuid5(interview_id, str(idx))


def _turns(interview_id: UUID, role: str) -> Select[tuple[Turn]]:
    return (
        select(Turn).where(Turn.interview_id == interview_id, Turn.role == role).order_by(Turn.idx)
    )

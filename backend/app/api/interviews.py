import asyncio
import logging
from collections.abc import AsyncIterator, Sequence
from contextlib import asynccontextmanager, suppress
from datetime import UTC, datetime
from typing import Annotated, Any
from uuid import UUID

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Request,
    WebSocket,
    WebSocketDisconnect,
    status,
)
from pydantic import BaseModel, TypeAdapter, ValidationError
from redis.asyncio import Redis
from redis.exceptions import LockError
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import (
    CurrentUser,
    QueueDep,
    SessionDep,
    SettingsDep,
    get_engine,
    limit_by_user,
)
from app.api.schemas import (
    AnswerMessage,
    AuthMessage,
    EndedMessage,
    EndMessage,
    ErrorMessage,
    FeedbackMessage,
    InterviewCreateIn,
    InterviewDetailOut,
    InterviewOut,
    QuestionMessage,
    RemarkMessage,
    StatusMessage,
    TurnOut,
)
from app.core.security import InvalidTokenError, read_token
from app.db.models import Interview, Project, Role, User
from app.llm.provider import LLMBudgetError, LLMError, LLMQuotaError
from app.services.interview.engine import InterviewEngine, Step, time_left_s
from app.services.interview.inputs import has_authored_code
from app.services.jobs import JobQueue
from app.services.reports import Results, results_of

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/interviews", tags=["interviews"])

AUTH_TIMEOUT_S = 10
LOCK_TIMEOUT_S = 300
# Once its lock has expired a step may no longer be the only one, so it is cut off before that
STEP_TIMEOUT_S = LOCK_TIMEOUT_S - 10
# How long a request to end the interview waits for a step that is running. A step takes as long
# as the model does: seconds as a rule, minutes on a bad day. After this the reply is "try again":
# breaking in could lose the answer being judged, and many proxies hang up after 60 s anyway.
END_WAIT_S = 45
CLIENT_MESSAGE: TypeAdapter[AnswerMessage | EndMessage] = TypeAdapter(AnswerMessage | EndMessage)


def to_out(interview: Interview, results: Results) -> InterviewOut:
    return InterviewOut.model_validate(
        {
            "id": interview.id,
            "mode": interview.mode,
            "status": interview.status,
            "error": interview.error,
            "time_limit_s": interview.time_limit_s,
            "time_left_s": time_left_s(interview, datetime.now(UTC)),
            "project_names": interview.project_names,
            "topics_covered": interview.topics_covered,
            "topics_total": len(interview.topic_plan),
            "started_at": interview.started_at,
            "ended_at": interview.ended_at,
            "created_at": interview.created_at,
        }
        | results._asdict()
    )


async def with_results(session: AsyncSession, interview: Interview) -> InterviewOut:
    results = await results_of(session, [interview.id], for_reviewer=False)
    return to_out(interview, results[interview.id])


async def get_readable_interview(
    interview_id: UUID, user: CurrentUser, session: SessionDep
) -> Interview:
    """For the candidate who took it, and for reviewers."""
    interview = await session.get(Interview, interview_id)
    reviewing = user.role in (Role.REVIEWER, Role.ADMIN)
    # Practice runs are private to the candidate
    if interview is None or not (
        interview.candidate_id == user.id or (reviewing and interview.mode == "interview")
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Interview not found")
    return interview


ReadableInterview = Annotated[Interview, Depends(get_readable_interview)]


@router.post(
    "",
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(limit_by_user("interviews", 10, 3600))],
)
async def create_interview(
    body: InterviewCreateIn, user: CurrentUser, session: SessionDep, settings: SettingsDep
) -> InterviewOut:
    ids = list(dict.fromkeys(body.project_ids))
    rows = await session.scalars(
        select(Project).where(Project.id.in_(ids), Project.user_id == user.id)
    )
    projects = {project.id: project for project in rows}
    if len(projects) != len(ids):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Project not found")
    for project in projects.values():
        if project.repo is None or project.repo.status != "done":
            raise HTTPException(
                status.HTTP_409_CONFLICT, f"Analyse the repository of “{project.name}” first"
            )
        if not await has_authored_code(session, project.repo.id):
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"No code in “{project.name}” matches your git emails. Add the email you "
                "commit with to your profile, then analyse the repository again.",
            )
    interview = Interview(
        candidate_id=user.id,
        mode=body.mode,
        time_limit_s=body.time_limit_s,
        token_budget=settings.interview_token_budget,
        project_ids=ids,
        project_names=[projects[id_].name for id_ in ids],
    )
    session.add(interview)
    await session.commit()
    return to_out(interview, Results())


@router.get("")
async def list_interviews(user: CurrentUser, session: SessionDep) -> list[InterviewOut]:
    """The latest 100. Building a list of thousands would hold up everybody's requests."""
    rows: Sequence[Interview] = (
        await session.scalars(
            select(Interview)
            .where(Interview.candidate_id == user.id)
            .order_by(Interview.id.desc())
            .limit(100)
        )
    ).all()
    results = await results_of(session, [interview.id for interview in rows], for_reviewer=False)
    return [to_out(interview, results[interview.id]) for interview in rows]


@router.get("/{interview_id}")
async def get_interview(interview: ReadableInterview, session: SessionDep) -> InterviewDetailOut:
    await session.refresh(interview, ["turns"])
    return InterviewDetailOut(
        **(await with_results(session, interview)).model_dump(),
        turns=[TurnOut.model_validate(turn) for turn in interview.turns],
    )


@asynccontextmanager
async def one_step_at_a_time(
    redis: Redis, interview_id: UUID, wait_s: float | None = None
) -> AsyncIterator[None]:
    """Hold this while the engine runs: two tabs or requests must not move one interview at once.

    Raises LockError if another step is still running after `wait_s`.
    """
    lock = redis.lock(
        f"interview:{interview_id}",
        timeout=LOCK_TIMEOUT_S,
        sleep=0.5,  # between attempts: a crowd of waiting tabs must not keep Redis busy
        blocking_timeout=wait_s,
    )
    async with lock, asyncio.timeout(STEP_TIMEOUT_S):
        yield


@router.post("/{interview_id}/end", dependencies=[Depends(limit_by_user("ends", 30, 3600))])
async def end_interview(
    interview: ReadableInterview,
    user: CurrentUser,
    session: SessionDep,
    queue: QueueDep,
    request: Request,
) -> InterviewOut:
    if interview.candidate_id != user.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Interview not found")
    # No transaction may stay open from here on. It would keep a connection while the engine needs
    # its own, and creating LangGraph's tables on first use waits for every open one to finish.
    await session.commit()
    engine = await get_engine(request)
    try:
        async with one_step_at_a_time(request.app.state.redis, interview.id, END_WAIT_S):
            await session.refresh(interview)
            await session.commit()
            if interview.status in ("created", "active"):
                await engine.end(interview.id)
                await queue.score_interview(interview.id)
    except LockError as exc:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "The AI is still busy with this interview. Try again in a moment.",
        ) from exc
    await session.refresh(interview)
    return await with_results(session, interview)


@router.post(
    "/{interview_id}/score",
    status_code=status.HTTP_202_ACCEPTED,
    dependencies=[Depends(limit_by_user("scorings", 10, 3600))],
)
async def score_again(
    interview: ReadableInterview, session: SessionDep, queue: QueueDep
) -> InterviewOut:
    """Repeat a scoring that failed. If it is under way or done already, nothing changes."""
    if interview.status in ("created", "active"):
        raise HTTPException(status.HTTP_409_CONFLICT, "This interview has not ended yet.")
    # Checked and changed in one statement, so that a double click queues one job
    claimed = await session.scalar(
        update(Interview)
        .where(Interview.id == interview.id, Interview.status == "failed")
        .values(status="scoring", error=None)
        .returning(Interview.id)
    )
    await session.commit()
    await session.refresh(interview)
    if claimed:
        try:
            await queue.score_interview(interview.id)
        except Exception:
            interview.status = "failed"
            interview.error = "The scoring could not be queued. Try again."
            await session.commit()
            raise
    return await with_results(session, interview)


@router.websocket("/{interview_id}/ws")
async def interview_socket(websocket: WebSocket, interview_id: UUID) -> None:
    await websocket.accept()
    app = websocket.app
    async with app.state.session_factory() as session:
        interview = await _authenticate(websocket, session, interview_id)
    if interview is None:
        return
    lazy_engine = app.state.interview_engine
    connection = _Connection(websocket, interview_id, await lazy_engine(), app.state)
    try:
        await connection.run()
    except WebSocketDisconnect:
        pass  # the interview is checkpointed; the candidate can reconnect


async def _authenticate(
    websocket: WebSocket, session: AsyncSession, interview_id: UUID
) -> Interview | None:
    """The token travels in the first message, because URLs end up in access logs."""
    try:
        async with asyncio.timeout(AUTH_TIMEOUT_S):
            message = AuthMessage.model_validate_json(await websocket.receive_text())
        user_id = read_token(message.token, "access", websocket.app.state.settings)
    except (TimeoutError, ValidationError, InvalidTokenError):
        await _send(websocket, ErrorMessage(code="unauthorized", message="Please sign in again."))
        await websocket.close(status.WS_1008_POLICY_VIOLATION)
        return None
    except WebSocketDisconnect:
        return None
    interview = await session.get(Interview, interview_id)
    if (
        interview is None
        or interview.candidate_id != user_id
        or not await session.get(User, user_id)
    ):
        await _send(websocket, ErrorMessage(code="not_found", message="Interview not found."))
        await websocket.close(status.WS_1008_POLICY_VIOLATION)
        return None
    return interview


async def _send(websocket: WebSocket, message: BaseModel) -> None:
    await websocket.send_text(message.model_dump_json())


class _Connection:
    """One browser tab taking part in one interview."""

    def __init__(
        self, websocket: WebSocket, interview_id: UUID, engine: InterviewEngine, state: Any
    ) -> None:
        self._websocket = websocket
        self._id = interview_id
        self._engine = engine
        self._state = state

    async def run(self) -> None:
        step = await self._advance(None)
        while step is None or not step.ended:
            message = await self._receive()
            if message is not None:
                step = await self._advance(message) or step
        report_url = f"/api/v1/interviews/{self._id}/report"
        await _send(self._websocket, EndedMessage(report_url=report_url, remark=step.remark))
        await self._websocket.close()

    async def _receive(self) -> AnswerMessage | EndMessage | None:
        """The next valid message, or the end of the interview once its time is up."""
        interview = await self._load()
        try:
            async with asyncio.timeout(time_left_s(interview, datetime.now(UTC))):
                raw = await self._websocket.receive_text()
        except TimeoutError:
            return EndMessage(type="end")
        try:
            return CLIENT_MESSAGE.validate_json(raw)
        except ValidationError:
            await _send(
                self._websocket,
                ErrorMessage(code="bad_message", message="That message was not understood."),
            )
            return None

    async def _advance(self, message: AnswerMessage | EndMessage | None) -> Step | None:
        """Run the engine, then tell the client where things stand. None if the AI failed."""
        try:
            async with one_step_at_a_time(self._state.redis, self._id):
                interview = await self._load()
                if interview.status not in ("created", "active"):
                    return Step(question=None, feedback=None, ended=True)
                if isinstance(message, AnswerMessage):
                    step = await self._engine.answer(
                        self._id,
                        str(message.turn_id),
                        message.text,
                        spoken=message.spoken,
                        stt_confidence=message.stt_confidence,
                        out_of_time=message.out_of_time,
                        on_remark=self._say,
                    )
                elif message is not None:
                    step = await self._engine.end(self._id)
                else:
                    step = await self._engine.resume(self._id, self._say)
        except (LLMError, TimeoutError) as exc:
            logger.exception("interview %s: the AI failed", self._id)
            if isinstance(exc, LLMBudgetError | LLMQuotaError):
                text = str(exc)  # there is no point in trying again today
            elif isinstance(message, AnswerMessage):
                text = "The AI did not respond. Your answer is saved. Send it again to continue."
            else:
                text = "The AI did not respond. Reload the page to try again."
            await _send(self._websocket, ErrorMessage(code="ai_unavailable", message=text))
            return None
        if step.ended:
            queue: JobQueue = self._state.queue
            await queue.score_interview(self._id)
        await self._report(step, is_answer=isinstance(message, AnswerMessage))
        return step

    async def _say(self, remark: str) -> None:
        """Pass on what the interviewer says while the next question is still being written.

        If the candidate has gone, the step still runs to its end, so that the question is ready
        when they come back.
        """
        with suppress(WebSocketDisconnect, RuntimeError):
            await _send(self._websocket, RemarkMessage(text=remark))

    async def _report(self, step: Step, *, is_answer: bool) -> None:
        interview = await self._load()
        if is_answer and step.feedback and interview.mode == "practice":
            await _send(self._websocket, FeedbackMessage.model_validate(step.feedback))
        await _send(
            self._websocket,
            StatusMessage(
                time_left_s=time_left_s(interview, datetime.now(UTC)),
                topics_covered=interview.topics_covered,
                topics_total=len(interview.topic_plan),
            ),
        )
        if step.question:
            await _send(self._websocket, QuestionMessage.model_validate(step.question))

    async def _load(self) -> Interview:
        async with self._state.session_factory() as session:
            interview: Interview = await session.get_one(Interview, self._id)
            return interview

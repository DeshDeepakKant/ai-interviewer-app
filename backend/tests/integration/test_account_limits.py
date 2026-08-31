"""What one account must not be able to do to everybody else: stall the site, fill the database or
keep every worker busy."""

import asyncio
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from threading import Event
from typing import Any
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response
from redis import Redis
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.api import interviews
from app.core.config import Settings
from app.db.models import Claim, Interview, Project, RepoJob, Resume
from app.db.session import create_session_factory
from app.llm.fake import FakeLLMProvider
from app.runtime import Runtime
from app.services.interview.engine import InterviewEngine, Step
from app.services.resume_parser import parse_resume
from tests.support.replies import GOOD_ANSWER, interview_replies
from tests.support.seed import Seeded

INTERVIEWS = "/api/v1/interviews"
PROJECTS = "/api/v1/projects"
Headers = dict[str, str]
SignIn = Callable[..., Headers]
Seed = Callable[..., Seeded]
UseLLM = Callable[[FakeLLMProvider], None]


def at_once(calls: Sequence[Callable[[], Response]]) -> list[Response]:
    with ThreadPoolExecutor(len(calls)) as pool:
        return list(pool.map(lambda call: call(), calls))


# --- ending interviews


@pytest.fixture
def one_connection(client: TestClient, settings: Settings) -> None:
    """The app with a single pooled connection: whoever keeps it while needing more is stuck."""
    state = client.app.state  # type: ignore[attr-defined]
    state.engine = create_async_engine(
        settings.database_url, pool_size=1, max_overflow=0, pool_timeout=3
    )
    state.session_factory = create_session_factory(state.engine)
    state.runtime = replace(state.runtime, session_factory=state.session_factory)


@pytest.fixture
def ends(monkeypatch: pytest.MonkeyPatch) -> list[UUID]:
    """The interviews the engine was asked to end, once per time it was asked."""
    asked: list[UUID] = []
    original = InterviewEngine.end

    async def end(self: InterviewEngine, interview_id: UUID) -> Step:
        asked.append(interview_id)
        return await original(self, interview_id)

    monkeypatch.setattr(InterviewEngine, "end", end)
    return asked


def queued_jobs(settings: Settings) -> int:
    with Redis.from_url(settings.redis_url) as redis:
        return int(redis.zcard("arq:queue"))  # type: ignore[arg-type]


def create_interview(client: TestClient, headers: Headers, seeded: Seeded) -> str:
    body = {"project_ids": [str(seeded.project_id)], "time_limit_s": 900}
    response = client.post(INTERVIEWS, json=body, headers=headers)
    assert response.status_code == 201, response.text
    interview_id: str = response.json()["id"]
    return interview_id


def test_ending_sets_up_the_engine_with_no_transaction_open(
    client: TestClient, sign_in: SignIn, seed: Seed, one_connection: None
) -> None:
    """If LangGraph's tables are still missing, creating them waits for every open transaction."""
    state = client.app.state  # type: ignore[attr-defined]
    set_up = state.interview_engine

    async def interview_engine() -> InterviewEngine:
        assert state.engine.pool.checkedout() == 0
        engine: InterviewEngine = await set_up()
        return engine

    state.interview_engine = interview_engine
    headers = sign_in()
    url = f"{INTERVIEWS}/{create_interview(client, headers, seed())}/end"
    assert client.post(url, headers=headers).json()["status"] == "scoring"


def test_ending_interviews_in_parallel_neither_stalls_nor_runs_twice(
    client: TestClient,
    sign_in: SignIn,
    seed: Seed,
    one_connection: None,
    ends: list[UUID],
    settings: Settings,
) -> None:
    headers = sign_in()
    seeded = seed()
    ids = [create_interview(client, headers, seeded) for _ in range(2)]

    responses = at_once(
        [lambda id_=id_: client.post(f"{INTERVIEWS}/{id_}/end", headers=headers) for id_ in ids * 4]
    )

    assert [response.status_code for response in responses] == [200] * 8
    assert {response.json()["status"] for response in responses} == {"scoring"}
    assert sorted(map(str, ends)) == sorted(ids)
    assert queued_jobs(settings) == 2


class Slow(FakeLLMProvider):
    """Judging an answer takes until `finish` is set."""

    def __init__(self) -> None:
        super().__init__(interview_replies("next_topic"))
        self.judging, self.finish = Event(), Event()

    async def generate_json(self, **kwargs: Any) -> Any:
        if kwargs["prompt_id"] == "followup_decide":
            self.judging.set()
            await asyncio.to_thread(self.finish.wait, 10)
        return await super().generate_json(**kwargs)


def test_ending_waits_for_the_step_that_is_running(
    client: TestClient, sign_in: SignIn, seed: Seed, use_llm: UseLLM, settings: Settings
) -> None:
    headers = sign_in()
    interview_id = create_interview(client, headers, seed())
    llm = Slow()
    use_llm(llm)
    with client.websocket_connect(f"{INTERVIEWS}/{interview_id}/ws") as ws:
        ws.send_json({"type": "auth", "token": headers["Authorization"].removeprefix("Bearer ")})
        while (question := ws.receive_json())["type"] != "question":
            pass
        ws.send_json({"type": "answer", "turn_id": question["turn_id"], "text": GOOD_ANSWER})
        assert llm.judging.wait(5)
        with ThreadPoolExecutor(1) as pool:
            ending = pool.submit(client.post, f"{INTERVIEWS}/{interview_id}/end", headers=headers)
            with pytest.raises(TimeoutError):
                ending.result(timeout=0.5)
            llm.finish.set()
            assert ending.result(timeout=10).json()["status"] == "scoring"

    assert [call.prompt_id for call in llm.calls].count("followup_decide") == 1
    assert queued_jobs(settings) == 1


def test_ending_during_a_very_long_step_changes_nothing_and_can_be_repeated(
    client: TestClient,
    sign_in: SignIn,
    seed: Seed,
    settings: Settings,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(interviews, "END_WAIT_S", 0.1)
    headers = sign_in()
    url = f"{INTERVIEWS}/{create_interview(client, headers, seed())}"
    with Redis.from_url(settings.redis_url) as redis:
        redis.set(f"interview:{url.rpartition('/')[2]}", "a step in another process", ex=60)
        refused = client.post(f"{url}/end", headers=headers)
        assert refused.status_code == 409
        assert "Try again in a moment" in refused.json()["detail"]
        assert client.get(url, headers=headers).json()["status"] == "created"

        redis.flushdb()
    assert client.post(f"{url}/end", headers=headers).json()["status"] == "scoring"


def test_ending_is_limited(client: TestClient, sign_in: SignIn, seed: Seed) -> None:
    headers = sign_in()
    url = f"{INTERVIEWS}/{create_interview(client, headers, seed())}/end"
    codes = [client.post(url, headers=headers).status_code for _ in range(31)]
    assert codes == [200] * 30 + [429]


async def test_the_list_of_interviews_does_not_grow_for_ever(
    client: TestClient, sign_in: SignIn, session: AsyncSession
) -> None:
    headers = sign_in()
    user_id = await own_projects(client, headers, session, 0)
    interviews = [
        Interview(
            candidate_id=user_id,
            mode="practice",
            time_limit_s=900,
            token_budget=1,
            project_ids=[],
            project_names=[],
        )
        for _ in range(101)
    ]
    session.add_all(interviews)
    await session.commit()
    listed = [item["id"] for item in client.get(INTERVIEWS, headers=headers).json()]
    assert listed == sorted((str(item.id) for item in interviews), reverse=True)[:100]


# --- scoring again


@pytest.fixture
def interview_url(
    client: TestClient, sign_in: SignIn, seed: Seed, settings: Settings
) -> Callable[[str], tuple[str, Headers]]:
    """An interview with the given status: its URL, and its candidate's headers."""

    async def set_status(status: str) -> None:
        engine = create_async_engine(settings.database_url)
        async with engine.begin() as connection:
            await connection.execute(update(Interview).values(status=status, error="It failed."))
        await engine.dispose()

    def create(status: str) -> tuple[str, Headers]:
        headers = sign_in()
        url = f"{INTERVIEWS}/{create_interview(client, headers, seed())}"
        asyncio.run(set_status(status))
        return url, headers

    return create


InterviewUrl = Callable[[str], tuple[str, Headers]]


async def test_a_double_click_scores_once(
    client: TestClient, interview_url: InterviewUrl, settings: Settings, session: AsyncSession
) -> None:
    url, headers = await asyncio.to_thread(interview_url, "failed")
    # While this lock is held every request can read "failed", but none can change it
    await session.execute(select(Interview.id).with_for_update())
    clicks = [lambda: client.post(f"{url}/score", headers=headers)] * 4
    clicking = asyncio.create_task(asyncio.to_thread(at_once, clicks))
    await asyncio.sleep(0.5)
    await session.commit()
    responses = await clicking
    assert [response.status_code for response in responses] == [202] * 4
    assert {response.json()["status"] for response in responses} == {"scoring"}
    assert queued_jobs(settings) == 1


@pytest.mark.parametrize("status", ["scoring", "done"])
def test_scoring_again_changes_nothing_unless_it_failed(
    client: TestClient, interview_url: InterviewUrl, settings: Settings, status: str
) -> None:
    url, headers = interview_url(status)
    [before] = client.get(INTERVIEWS, headers=headers).json()
    response = client.post(f"{url}/score", headers=headers)
    assert (response.status_code, response.json()) == (202, before)
    assert queued_jobs(settings) == 0


@pytest.mark.parametrize("status", ["created", "active"])
def test_an_interview_is_not_scored_before_it_has_ended(
    client: TestClient, interview_url: InterviewUrl, status: str
) -> None:
    url, headers = interview_url(status)
    response = client.post(f"{url}/score", headers=headers)
    assert (response.status_code, response.json()["detail"]) == (
        409,
        "This interview has not ended yet.",
    )


def test_a_scoring_that_cannot_be_queued_can_be_tried_again(
    client: TestClient, interview_url: InterviewUrl
) -> None:
    class Broken:
        async def score_interview(self, interview_id: UUID) -> None:
            raise ConnectionError

    url, headers = interview_url("failed")
    state = client.app.state  # type: ignore[attr-defined]
    queue, state.queue = state.queue, Broken()
    with pytest.raises(ConnectionError):
        client.post(f"{url}/score", headers=headers)
    interview = client.get(url, headers=headers).json()
    assert (interview["status"], interview["error"]) == (
        "failed",
        "The scoring could not be queued. Try again.",
    )
    state.queue = queue
    assert client.post(f"{url}/score", headers=headers).json()["status"] == "scoring"


def test_scoring_again_is_limited(client: TestClient, interview_url: InterviewUrl) -> None:
    url, headers = interview_url("done")
    codes = [client.post(f"{url}/score", headers=headers).status_code for _ in range(11)]
    assert codes == [202] * 10 + [429]


# --- projects


async def own_projects(client: TestClient, headers: Headers, session: AsyncSession, n: int) -> UUID:
    """Give the account n projects. Returns the user's id."""
    user_id = UUID(client.get("/api/v1/auth/me", headers=headers).json()["id"])
    session.add_all(
        Project(user_id=user_id, name=f"Project {i}", claims=[], repo=None) for i in range(n)
    )
    await session.commit()
    return user_id


async def test_an_account_has_at_most_thirty_projects(
    client: TestClient, sign_in: SignIn, session: AsyncSession
) -> None:
    headers = sign_in()
    await own_projects(client, headers, session, 29)

    def add() -> Response:
        return client.post(PROJECTS, json={"name": "One more"}, headers=headers)

    codes = sorted(response.status_code for response in at_once([add] * 5))
    assert codes == [201] + [409] * 4
    assert "Remove one" in add().json()["detail"]
    listed = client.get(PROJECTS, headers=headers).json()
    assert len(listed) == 30

    # Somebody else's projects do not count, and removing one makes room
    other = sign_in("ravi@example.com")
    assert client.post(PROJECTS, json={"name": "Mine"}, headers=other).status_code == 201
    client.delete(f"{PROJECTS}/{listed[0]['id']}", headers=headers)
    assert add().status_code == 201


async def test_a_resume_adds_only_the_projects_that_fit(
    client: TestClient, sign_in: SignIn, session: AsyncSession, runtime: Runtime
) -> None:
    user_id = await own_projects(client, sign_in(), session, 28)
    resume = Resume(
        user_id=user_id, filename="cv.pdf", text_encrypted=runtime.cipher.encrypt("text")
    )
    session.add(resume)
    await session.commit()

    def project(name: str) -> dict[str, Any]:
        claims = [{"text": f"{name} is fast", "kind": "feature"}]
        return {"name": name, "description": "", "stack": [], "repo_urls": [], "claims": claims}

    names = ["First", "Second", "Third", "Project 0"]
    parsed = {
        "projects": [project(name) for name in names],
        "skills": [],
        "links": [],
        "injection_detected": False,
    }
    llm = FakeLLMProvider({"resume_parse": [parsed]})
    await parse_resume(session, resume.id, llm, runtime.embeddings, runtime.cipher)

    owned = select(Project.name).where(Project.user_id == user_id).order_by(Project.id)
    assert list(await session.scalars(owned))[28:] == ["First", "Second"]
    assert resume.status == "parsed"
    # A project the account already has gets its claims, whether or not there is room for more
    claimed = select(Project.name).join(Claim).order_by(Project.id)
    assert list(await session.scalars(claimed)) == ["Project 0", "First", "Second"]


# --- analyses


@pytest.fixture
def add_repo(client: TestClient) -> Callable[[Headers, str], str]:
    """Create a project with a repo. Returns the URL that starts its analysis."""

    def add(headers: Headers, name: str) -> str:
        body = {"name": name, "repo_url": f"https://github.com/asha/{name}"}
        project = client.post(PROJECTS, json=body, headers=headers).json()
        return f"/api/v1/repos/{project['repo']['id']}/analyze"

    return add


AddRepo = Callable[[Headers, str], str]


async def nothing_to_do(runtime: Runtime, repo_id: UUID) -> None:
    return None


def test_an_account_has_one_analysis_at_a_time(
    client: TestClient, sign_in: SignIn, add_repo: AddRepo, run_jobs: Callable[..., None]
) -> None:
    headers = sign_in()
    first, second = add_repo(headers, "first"), add_repo(headers, "second")
    assert client.post(first, headers=headers).status_code == 202

    refused = client.post(second, headers=headers)
    assert (refused.status_code, refused.json()["detail"]) == (
        409,
        "Another of your projects is being analysed. Start this one when it has finished.",
    )
    assert client.post(first, headers=headers).json()["status"] == "queued"  # still harmless
    other = sign_in("ravi@example.com")
    assert client.post(add_repo(other, "theirs"), headers=other).status_code == 202

    run_jobs(nothing_to_do)
    assert client.post(second, headers=headers).status_code == 202


async def test_two_analyses_started_at_the_same_moment_do_not_both_get_through(
    client: TestClient, sign_in: SignIn, add_repo: AddRepo, session: AsyncSession
) -> None:
    headers = sign_in()
    urls = [add_repo(headers, f"repo-{n}") for n in range(4)]
    responses = at_once([lambda url=url: client.post(url, headers=headers) for url in urls])
    assert sorted(response.status_code for response in responses) == [202, 409, 409, 409]
    assert await session.scalar(select(func.count()).select_from(RepoJob)) == 1


async def test_an_analysis_left_behind_by_a_dead_worker_does_not_block_the_account_for_ever(
    client: TestClient, sign_in: SignIn, add_repo: AddRepo, session: AsyncSession
) -> None:
    headers = sign_in()
    first, second = add_repo(headers, "first"), add_repo(headers, "second")
    client.post(first, headers=headers)

    async def last_heard_of(minutes_ago: int) -> None:
        when = datetime.now(UTC) - timedelta(minutes=minutes_ago)
        await session.execute(update(RepoJob).values(updated_at=when))
        await session.commit()

    await last_heard_of(minutes_ago=49)  # a job may run for 45 minutes
    assert client.post(second, headers=headers).status_code == 409
    await last_heard_of(minutes_ago=51)
    assert client.post(second, headers=headers).status_code == 202

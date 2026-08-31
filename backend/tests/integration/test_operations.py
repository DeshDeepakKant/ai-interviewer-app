"""The admin command, request limits and the job that tidies up abandoned interviews."""

from datetime import UTC, datetime, timedelta

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from redis.asyncio import Redis
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.cli import set_role
from app.core.config import Settings
from app.core.rate_limit import check_limit
from app.db.models import Interview, RefreshToken, Report, Resume, Role, User
from app.main import create_app
from app.runtime import Runtime
from app.workers.tasks import delete_expired, finish_abandoned_interviews


async def test_set_role(session: AsyncSession) -> None:
    session.add(User(email="meera@example.com", password_hash="x"))
    await session.commit()
    assert await set_role(session, " Meera@Example.com ", Role.REVIEWER)
    assert (await session.scalars(select(User.role))).one() == Role.REVIEWER
    assert not await set_role(session, "nobody@example.com", Role.ADMIN)


def test_password_guessing_is_slowed_down(client: TestClient) -> None:
    body = {"email": "asha@example.com", "password": "wrong password"}
    responses = [client.post("/api/v1/auth/login", json=body) for _ in range(11)]
    assert [response.status_code for response in responses] == [401] * 10 + [429]
    assert 1 <= int(responses[-1].headers["Retry-After"]) <= 60


def test_changing_addresses_in_a_header_does_not_reset_the_limit(client: TestClient) -> None:
    body = {"email": "asha@example.com", "password": "wrong password"}
    codes = [
        client.post(
            "/api/v1/auth/login",
            json=body,
            headers={"X-Forwarded-For": f"203.0.113.{n}", "CF-Connecting-IP": f"203.0.113.{n}"},
        ).status_code
        for n in range(11)
    ]
    assert codes == [401] * 10 + [429]


def test_behind_a_proxy_each_client_has_its_own_limit(
    settings: Settings, empty_redis: None
) -> None:
    proxied = settings.model_copy(update={"client_ip_header": "CF-Connecting-IP"})
    body = {"email": "asha@example.com", "password": "wrong password"}
    with TestClient(create_app(proxied)) as client:

        def attempt(address: str) -> int:
            headers = {"CF-Connecting-IP": address}
            return client.post("/api/v1/auth/login", json=body, headers=headers).status_code

        assert [attempt("203.0.113.7") for _ in range(11)] == [401] * 10 + [429]
        assert attempt("203.0.113.8") == 401


async def test_nothing_runs_without_its_limit_while_redis_is_down() -> None:
    redis = Redis.from_url("redis://127.0.0.1:1/0")
    with pytest.raises(HTTPException) as error:
        await check_limit(redis, "x", "someone", 1, 60)
    assert error.value.status_code == 503
    await redis.aclose()


def test_an_oversized_request_is_refused_before_anything_else(client: TestClient) -> None:
    body = {"email": "asha@example.com", "password": "x" * 100_000}
    assert client.post("/api/v1/auth/login", json=body).status_code == 413


async def test_abandoned_interviews_are_closed_and_scored(
    runtime: Runtime, session: AsyncSession
) -> None:
    user = User(email="asha@example.com", password_hash="x")
    session.add(user)
    await session.flush()
    now = datetime.now(UTC)

    def interview(status: str, minutes_ago: int) -> Interview:
        return Interview(
            candidate_id=user.id,
            mode="interview",
            status=status,
            time_limit_s=900,
            token_budget=1,
            project_ids=[],
            project_names=[],
            started_at=now - timedelta(minutes=minutes_ago),
            ended_at=now - timedelta(minutes=minutes_ago) if status == "scoring" else None,
        )

    running, abandoned = interview("active", 20), interview("active", 60)
    just_ended, lost = interview("scoring", 30), interview("scoring", 30)
    lost.updated_at = now - timedelta(minutes=30)
    session.add_all([running, abandoned, just_ended, lost])
    await session.commit()

    await finish_abandoned_interviews({"runtime": runtime})

    for row in (running, abandoned, just_ended, lost):
        await session.refresh(row)
    assert [row.status for row in (running, abandoned)] == ["active", "done"]
    assert [row.status for row in (just_ended, lost)] == ["scoring", "done"]
    assert abandoned.ended_at == abandoned.started_at + timedelta(minutes=15)  # type: ignore[operator]
    reported = set(await session.scalars(select(Report.interview_id)))
    assert reported == {abandoned.id, lost.id}


async def test_expired_resumes_and_sessions_are_deleted(
    runtime: Runtime, session: AsyncSession
) -> None:
    user = User(email="asha@example.com", password_hash="x")
    session.add(user)
    await session.flush()
    now, day = datetime.now(UTC), timedelta(days=1)
    kept_for = runtime.settings.resume_retention
    for name, age in (("old", kept_for + day), ("recent", kept_for - day)):
        session.add(
            Resume(user_id=user.id, filename=name, text_encrypted=b"x", created_at=now - age)
        )
    for name, left in (("expired", -day), ("current", day)):
        session.add(RefreshToken(user_id=user.id, token_hash=name, expires_at=now + left))
    await session.commit()

    await delete_expired({"runtime": runtime})

    assert list(await session.scalars(select(Resume.filename))) == ["recent"]
    assert list(await session.scalars(select(RefreshToken.token_hash))) == ["current"]

"""WORKER_IN_API=true: one process serves the API and runs the jobs."""

import asyncio
import time
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings
from app.db.models import Resume, User
from app.main import create_app
from tests.support.pdf import make_pdf


@pytest.fixture
def client(settings: Settings, empty_redis: None) -> Iterator[TestClient]:
    with TestClient(create_app(settings.model_copy(update={"worker_in_api": True}))) as client:
        yield client


def test_an_uploaded_resume_is_parsed_without_a_separate_worker(
    client: TestClient, sign_in: Callable[..., dict[str, str]]
) -> None:
    headers = sign_in()
    files = {"file": ("cv.pdf", make_pdf("Asha Rao built DocChat"), "application/pdf")}
    resume = client.post("/api/v1/resumes", files=files, headers=headers).json()

    deadline = time.monotonic() + 20
    while resume["status"] != "parsed" and time.monotonic() < deadline:
        time.sleep(0.1)
        resume = client.get(f"/api/v1/resumes/{resume['id']}", headers=headers).json()
    assert (resume["status"], resume["error"]) == ("parsed", None)


@pytest.fixture
async def expired_resume(session: AsyncSession) -> None:
    user = User(email="old@example.com", password_hash="x")
    session.add(user)
    await session.flush()
    long_ago = datetime.now(UTC) - timedelta(days=91)
    resume = Resume(user_id=user.id, filename="cv.pdf", text_encrypted=b"x", created_at=long_ago)
    session.add(resume)
    await session.commit()


async def test_expired_resumes_go_when_the_worker_starts(
    expired_resume: None, client: TestClient, session: AsyncSession
) -> None:
    """A host that sleeps when idle is seldom awake at 03:00, when the daily job runs."""
    left: int | None = 1
    async with asyncio.timeout(20):
        while left:
            await asyncio.sleep(0.1)
            left = await session.scalar(select(func.count()).select_from(Resume))

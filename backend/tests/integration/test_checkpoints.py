"""LangGraph's tables on a new database, which is what the first deployment has."""

import asyncio
from collections.abc import Callable

from sqlalchemy import pool, text
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import Settings
from app.main import create_app
from app.services.interview.checkpoints import LazyCheckpointer
from tests.integration.conftest import REDIS_URL


async def test_the_first_interview_does_not_wait_for_open_transactions(
    empty_database_url: str, make_settings: Callable[..., Settings]
) -> None:
    """Creating the tables does wait for them, also for one of the request that needs the tables."""
    app = create_app(make_settings(database_url=empty_database_url, redis_url=REDIS_URL))
    other = create_async_engine(empty_database_url, poolclass=pool.NullPool)
    async with app.router.lifespan_context(app):
        async with other.connect() as session, asyncio.timeout(5):
            await session.execute(text("SELECT 1"))  # and neither commit nor roll back
            await app.state.interview_engine()
    await other.dispose()


async def test_two_first_requests_create_the_tables_once(empty_database_url: str) -> None:
    checkpointer = LazyCheckpointer(empty_database_url)
    try:
        first, second = await asyncio.gather(checkpointer.get(), checkpointer.get())
        assert first is second
    finally:
        await checkpointer.close()

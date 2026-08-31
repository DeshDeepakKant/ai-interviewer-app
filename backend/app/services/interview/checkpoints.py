import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from langgraph.checkpoint.postgres.aio import AsyncPostgresSaver
from psycopg import AsyncConnection, Error
from psycopg.rows import DictRow, dict_row
from psycopg_pool import AsyncConnectionPool
from sqlalchemy import make_url

logger = logging.getLogger(__name__)

CREATE_TABLES_TIMEOUT_S = 30


def libpq_url(database_url: str) -> str:
    """Settings.database_url for psycopg, which uses libpq's name for asyncpg's `ssl`."""
    url = make_url(database_url).set(drivername="postgresql")
    query = {"sslmode" if key == "ssl" else key: value for key, value in url.query.items()}
    return url.set(query=query).render_as_string(hide_password=False)


class LazyCheckpointer:
    """Opens its pool on first use, and creates LangGraph's tables if they are not there yet.

    The API can therefore start, and report itself as degraded, while Postgres is down.
    """

    def __init__(self, database_url: str) -> None:
        self._url = libpq_url(database_url)
        self._pool: AsyncConnectionPool[AsyncConnection[DictRow]] = AsyncConnectionPool(
            self._url,
            min_size=0,
            max_size=10,
            open=False,
            kwargs={"autocommit": True, "prepare_threshold": 0, "row_factory": dict_row},
        )
        self._saver: AsyncPostgresSaver | None = None
        self._lock = asyncio.Lock()

    async def create_tables(self) -> None:
        """Call this before the first request, if Postgres is up by then.

        LangGraph's setup waits for every open transaction in the database. Inside a request, that
        could be the request's own, and it would wait for ever.
        """
        try:
            # Not from the pool, which keeps trying for a long time when Postgres is down
            async with (
                asyncio.timeout(CREATE_TABLES_TIMEOUT_S),
                AsyncPostgresSaver.from_conn_string(self._url) as saver,
            ):
                await saver.setup()
        except (Error, TimeoutError):
            logger.warning("LangGraph's tables have to wait for the first interview", exc_info=True)

    async def get(self) -> AsyncPostgresSaver:
        async with self._lock:  # two first requests must not both create the tables
            if self._saver is None:
                await self._pool.open()
                saver = AsyncPostgresSaver(self._pool)
                await saver.setup()
                self._saver = saver
            return self._saver

    async def close(self) -> None:
        await self._pool.close()


@asynccontextmanager
async def open_checkpointer(database_url: str) -> AsyncIterator[Any]:
    lazy = LazyCheckpointer(database_url)
    try:
        yield await lazy.get()
    finally:
        await lazy.close()

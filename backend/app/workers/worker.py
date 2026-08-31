"""The background worker: what it runs, and how the API can run it too."""

import asyncio
import contextlib
import logging
import logging.config
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from threading import Thread
from typing import Any

from arq import Worker, cron
from arq.connections import ArqRedis, RedisSettings
from arq.logs import default_log_config
from redis.asyncio import ConnectionPool
from sqlalchemy.ext.asyncio import create_async_engine

from app.core.config import Settings
from app.db.session import create_session_factory
from app.runtime import build_runtime
from app.services.repo_analyzer.pipeline import analyze
from app.workers import tasks

logger = logging.getLogger(__name__)

RESTART_DELAY_S = 10
# Longer than an analysis ever holds up the worker's event loop, or that would look like a timeout
REDIS_TIMEOUT_S = 60


def worker_options(settings: Settings) -> dict[str, Any]:
    """Arguments for arq's Worker."""

    async def startup(ctx: tasks.Context) -> None:
        ctx["engine"] = create_async_engine(settings.database_url, pool_pre_ping=True)
        ctx["runtime"] = build_runtime(settings, create_session_factory(ctx["engine"]))
        ctx["analyze"] = analyze
        await ctx["runtime"].embeddings.verify_dimension()

    async def shutdown(ctx: tasks.Context) -> None:
        if "engine" in ctx:
            await ctx["engine"].dispose()

    return {
        "functions": [tasks.parse_resume, tasks.analyze_repo, tasks.score_interview],
        "cron_jobs": [
            # Also at start: a host that sleeps when idle is seldom awake at 03:00
            cron(tasks.delete_expired, hour=3, minute=0, run_at_startup=True),
            cron(tasks.finish_abandoned_interviews, minute=set(range(0, 60, 5))),
        ],
        "redis_settings": RedisSettings.from_dsn(settings.redis_url),
        "on_startup": startup,
        "on_shutdown": shutdown,
        "max_jobs": 2,  # analyses are CPU and memory heavy
        # Gemini's free quota and a tenth of a CPU both make a big repo slow. Keep it below
        # projects.STALE_AFTER, or a second analysis could start next to the first.
        "job_timeout": 2700,
        "max_tries": 2,  # only used when a worker dies mid-job; failures are handled in the tasks
        "keep_result": 0,  # results live in Postgres
    }


@asynccontextmanager
async def worker_thread(settings: Settings) -> AsyncIterator[None]:
    """Run the worker inside this process, for a host with room for one container.

    It gets an event loop of its own. An analysis computes for seconds at a time, and on the
    caller's loop that would hold up every request, the host's health checks included.
    """
    logging.config.dictConfig(default_log_config(verbose=False))  # as the arq command does
    loop = asyncio.new_event_loop()
    worker = loop.create_task(_keep_running(settings))

    def run() -> None:
        # One core for this thread and the git processes it starts. A host with a CPU quota stops
        # the whole container once it is used up, and git on every core does that in no time.
        os.sched_setaffinity(0, {max(os.sched_getaffinity(0))})
        with contextlib.suppress(asyncio.CancelledError):
            loop.run_until_complete(worker)
        loop.close()

    thread = Thread(target=run, name="worker", daemon=True)
    thread.start()
    try:
        yield
    finally:
        loop.call_soon_threadsafe(worker.cancel)
        await asyncio.to_thread(thread.join)


async def _keep_running(settings: Settings) -> None:
    """arq's worker ends at the first Redis error, so this starts a new one."""
    while True:
        try:
            await _run_once(settings)
        except Exception:
            logger.exception("The worker stopped. A new one starts in %d s.", RESTART_DELAY_S)
        await asyncio.sleep(RESTART_DELAY_S)


async def _run_once(settings: Settings) -> None:
    # Without a timeout it would wait for ever on a connection that broke without a word
    timeouts = {"socket_timeout": REDIS_TIMEOUT_S, "socket_connect_timeout": REDIS_TIMEOUT_S}
    redis = ArqRedis(ConnectionPool.from_url(settings.redis_url, **timeouts))
    # One job at a time: two big analyses and the API together need more than 512 MB
    options: dict[str, Any] = worker_options(settings) | {"max_jobs": 1}
    worker = Worker(**options, redis_pool=redis, handle_signals=False)
    try:
        await worker.async_run()
    finally:
        # Worker.close() stops at the first error, so without Redis it would skip most of this
        jobs = list(worker.tasks.values())
        for job in jobs:
            job.cancel()
        await asyncio.gather(*jobs, return_exceptions=True)
        await options["on_shutdown"](worker.ctx)
        await redis.aclose(close_connection_pool=True)

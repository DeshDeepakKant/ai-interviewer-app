from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, nullcontext

from arq.connections import ArqRedis
from fastapi import APIRouter, FastAPI
from redis.asyncio import ConnectionPool
from sqlalchemy.ext.asyncio import create_async_engine

from app.api import auth, config, health, interviews, me, projects, reports, resumes, voice
from app.core.config import Settings
from app.db.session import create_session_factory
from app.runtime import build_runtime
from app.services.interview.checkpoints import LazyCheckpointer
from app.services.interview.engine import InterviewEngine
from app.services.jobs import ArqJobQueue
from app.voice.factory import build_speech
from app.web import SecurityHeaders, SinglePageApp
from app.workers.worker import worker_thread

# Enough for any JSON this API accepts. Routes that take a file set their own limit.
MAX_BODY_BYTES = 64 * 1024


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.engine = create_async_engine(settings.database_url, pool_pre_ping=True)
        app.state.session_factory = create_session_factory(app.state.engine)
        app.state.runtime = build_runtime(settings, app.state.session_factory)
        # Connects lazily, so the API can start and report "degraded" while Redis is down
        app.state.redis = ArqRedis(ConnectionPool.from_url(settings.redis_url))
        app.state.queue = ArqJobQueue(app.state.redis)
        app.state.speech = speech = build_speech(settings)
        app.state.checkpointer = checkpointer = LazyCheckpointer(settings.database_url)

        async def interview_engine() -> InterviewEngine:
            return InterviewEngine(app.state.runtime, await checkpointer.get())

        app.state.interview_engine = interview_engine
        try:
            await checkpointer.create_tables()
            async with worker_thread(settings) if settings.worker_in_api else nullcontext():
                yield
        finally:
            await checkpointer.close()
            if speech is not None:
                await speech.aclose()
            await app.state.redis.aclose()
            await app.state.engine.dispose()

    hosted = settings.web_dist is not None
    app = FastAPI(
        title="AI Interviewer",
        lifespan=lifespan,
        max_body_size=MAX_BODY_BYTES,
        # The page at /docs loads scripts from a CDN: not on an origin where people are signed in
        openapi_url=None if hosted else "/openapi.json",
    )
    app.state.settings = settings
    app.include_router(health.router)

    api = APIRouter(prefix="/api/v1")
    for module in (auth, config, resumes, projects, interviews, reports, voice, me):
        api.include_router(module.router)
    app.include_router(api)
    if settings.web_dist is not None:
        app.add_middleware(SecurityHeaders)
        # Last, so it only answers paths that no API route matched
        app.mount("/", SinglePageApp(directory=settings.web_dist, html=True), name="web")
    return app

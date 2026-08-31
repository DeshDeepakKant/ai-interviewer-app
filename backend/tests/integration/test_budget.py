"""The daily spending limit, against real rows in llm_calls."""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx2
import pytest
from google.genai import types
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import ModelPrice, Settings
from app.db.models import LLMCall
from app.db.session import create_session_factory
from app.llm.budget import BudgetedEmbeddings, DailyBudget
from app.llm.gemini import GeminiEmbeddingProvider, create_embedding_client
from app.llm.prompting import load_prompt, untrusted
from app.llm.provider import LLMBudgetError, LLMProvider
from app.llm.recorder import DbCallRecorder
from app.llm.schemas import ResumeParse
from app.runtime import Runtime, build_runtime

SENTENCE = "This server has used up its AI budget for today. Try again tomorrow."


async def spend(session: AsyncSession, usd: str, age: timedelta = timedelta()) -> None:
    call = LLMCall(
        prompt_id="question_gen",
        prompt_version=1,
        model="a-model",
        tokens_in=1,
        tokens_out=1,
        cost_usd=Decimal(usd),
        latency_ms=1,
        ok=True,
        created_at=datetime.now(UTC) - age,
    )
    session.add(call)
    await session.commit()


async def ask(llm: LLMProvider) -> Any:
    prompt = load_prompt("resume_parse")
    return await llm.generate_json(
        prompt_id=prompt.id,
        system=prompt.system,
        user=untrusted("resume", "Python developer"),
        schema=ResumeParse,
        model_tier="fast",
    )


@pytest.fixture
def runtime_with(settings: Settings, engine: Any) -> Callable[..., Runtime]:
    def build(**overrides: Any) -> Runtime:
        return build_runtime(settings.model_copy(update=overrides), create_session_factory(engine))

    return build


async def test_calls_stop_once_the_budget_is_used_up(
    session: AsyncSession, runtime_with: Callable[..., Runtime]
) -> None:
    runtime = runtime_with(llm_daily_budget_usd=Decimal("0.50"))
    await spend(session, "0.49")
    await ask(runtime.llm)
    await runtime.embeddings.embed(["a query"], "query")

    await spend(session, "0.01")
    with pytest.raises(LLMBudgetError) as from_llm:
        await ask(runtime.llm)
    with pytest.raises(LLMBudgetError) as from_embeddings:
        await runtime.embeddings.embed(["a query"], "query")
    assert str(from_llm.value) == str(from_embeddings.value) == SENTENCE
    await runtime.embeddings.verify_dimension()  # the worker still starts: it has other jobs


async def test_only_the_last_24_hours_count(
    session: AsyncSession, runtime_with: Callable[..., Runtime]
) -> None:
    runtime = runtime_with(llm_daily_budget_usd=Decimal("0.50"))
    await spend(session, "100", age=timedelta(hours=24, minutes=1))
    await ask(runtime.llm)

    await spend(session, "0.50", age=timedelta(hours=23, minutes=59))
    with pytest.raises(LLMBudgetError):
        await ask(runtime.llm)


async def test_a_budget_of_zero_allows_nothing(runtime_with: Callable[..., Runtime]) -> None:
    with pytest.raises(LLMBudgetError):
        await ask(runtime_with(llm_daily_budget_usd=Decimal(0)).llm)


async def test_embeddings_count_and_stop_between_requests(
    session: AsyncSession, runtime_with: Callable[..., Runtime]
) -> None:
    """A repo is embedded in many requests: the one that reaches the limit is the last."""
    requests = 0

    def answer(request: httpx2.Request) -> httpx2.Response:
        nonlocal requests
        requests += 1
        return httpx2.Response(
            200,
            json={
                "embeddings": [{"values": [1.0]}] * 45,
                "usageMetadata": {"promptTokenCount": 1_000_000},
            },
        )

    runtime = runtime_with(llm_daily_budget_usd=Decimal("0.30"))
    transport = httpx2.AsyncClient(transport=httpx2.MockTransport(answer))
    gemini = GeminiEmbeddingProvider(
        create_embedding_client("test-key", types.HttpOptions(httpx_async_client=transport)),
        "gemini-embedding-2",
        1,
        {"gemini-embedding-2": ModelPrice(input=Decimal("0.20"), output=Decimal(0))},
        DbCallRecorder(runtime.session_factory),
    )
    budget = DailyBudget(runtime.session_factory, Decimal("0.30"))
    with pytest.raises(LLMBudgetError):
        await BudgetedEmbeddings(gemini, budget).embed(["text"] * 45 * 4, "document")

    assert requests == 2  # $0.20 is under the limit, $0.40 is over it
    calls = (await session.scalars(select(LLMCall))).all()
    assert [(call.prompt_id, call.cost_usd) for call in calls] == [("embed", Decimal("0.2"))] * 2
    with pytest.raises(LLMBudgetError):  # prompts and embeddings share one budget
        await ask(runtime.llm)

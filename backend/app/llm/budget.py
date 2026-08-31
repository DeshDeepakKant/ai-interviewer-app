"""The daily spending limit. Registration is open, so without it one visitor could run up the bill.

It counts what llm_calls says the last 24 hours have cost, whoever made the calls. A call that is
already running is not stopped, nor is the repair of its reply, so the total can end a little over.
"""

from collections.abc import Sequence
from datetime import timedelta
from decimal import Decimal

from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.db.models import LLMCall
from app.llm.provider import (
    EMBED_BATCH_SIZE,
    CallContext,
    EmbeddingProvider,
    EmbedTask,
    LLMBudgetError,
    LLMProvider,
    LLMResult,
    ModelTier,
)


class DailyBudget:
    def __init__(
        self, session_factory: async_sessionmaker[AsyncSession], limit_usd: Decimal
    ) -> None:
        self._session_factory = session_factory
        self._limit = limit_usd

    async def check(self) -> None:
        """Raise LLMBudgetError once the limit is reached."""
        last_day = LLMCall.created_at > func.now() - timedelta(days=1)
        async with self._session_factory() as session:
            spent = await session.scalar(select(func.sum(LLMCall.cost_usd)).where(last_day))
        if (spent or 0) >= self._limit:
            raise LLMBudgetError


class BudgetedLLM:
    """An LLMProvider that makes no call once the budget is used up."""

    def __init__(self, llm: LLMProvider, budget: DailyBudget) -> None:
        self._llm = llm
        self._budget = budget

    async def generate_json[T: BaseModel](
        self,
        *,
        prompt_id: str,
        system: str,
        user: str,
        schema: type[T],
        model_tier: ModelTier,
        temperature: float = 0.2,
        context: CallContext | None = None,
    ) -> LLMResult[T]:
        await self._budget.check()
        return await self._llm.generate_json(
            prompt_id=prompt_id,
            system=system,
            user=user,
            schema=schema,
            model_tier=model_tier,
            temperature=temperature,
            context=context,
        )


class BudgetedEmbeddings:
    """An EmbeddingProvider that makes no request once the budget is used up."""

    def __init__(self, embeddings: EmbeddingProvider, budget: DailyBudget) -> None:
        self._embeddings = embeddings
        self._budget = budget

    async def embed(self, texts: Sequence[str], task: EmbedTask) -> list[list[float]]:
        vectors: list[list[float]] = []
        # Checked before every request: a big repo takes dozens, which together can cost dollars
        for start in range(0, len(texts), EMBED_BATCH_SIZE):
            await self._budget.check()
            vectors += await self._embeddings.embed(texts[start : start + EMBED_BATCH_SIZE], task)
        return vectors

    async def verify_dimension(self) -> None:
        # Unchecked: the worker has to start whatever was spent, and before llm_calls exists
        await self._embeddings.verify_dimension()

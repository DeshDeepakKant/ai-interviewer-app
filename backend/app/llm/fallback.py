"""When one model service cannot answer, the next one is asked."""

import logging
from collections.abc import Sequence

from pydantic import BaseModel

from app.llm.provider import CallContext, LLMProvider, LLMQuotaError, LLMResult, ModelTier
from app.llm.structured import RequestFailed

logger = logging.getLogger(__name__)


class FallbackProvider:
    """Asks the providers in order until one answers.

    Only a failure to get a reply moves on. A reply that does not fit the schema, even after the
    repair attempt, still fails the step loudly.
    """

    def __init__(self, providers: Sequence[LLMProvider]) -> None:
        if not providers:
            raise ValueError("FallbackProvider needs at least one provider")
        *self._first, self._last = providers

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
        async def ask(provider: LLMProvider) -> LLMResult[T]:
            return await provider.generate_json(
                prompt_id=prompt_id,
                system=system,
                user=user,
                schema=schema,
                model_tier=model_tier,
                temperature=temperature,
                context=context,
            )

        for provider in self._first:
            try:
                return await ask(provider)
            except (LLMQuotaError, RequestFailed) as exc:
                # Both say what failed without quoting anything that was sent
                logger.warning("%s: %s. Asking the backup.", prompt_id, exc)
        return await ask(self._last)

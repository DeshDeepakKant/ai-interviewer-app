"""When one model service cannot answer, or not soon enough, the next one is asked."""

import asyncio
import logging
import time
from collections.abc import Sequence

from pydantic import BaseModel

from app.llm.provider import CallContext, LLMProvider, LLMQuotaError, LLMResult, ModelTier
from app.llm.structured import RequestFailed

logger = logging.getLogger(__name__)

# A candidate waits for these in the middle of the interview, and for this one after it. The others
# run in a job, where a slow answer is better than a weaker one.
INTERACTIVE_PROMPTS = frozenset({"question_gen", "followup_decide", "doubt_reply"})
SCORING_PROMPT = "rubric_score"

# A service that was too slow once usually stays slow for a while. Waiting for it again on every
# question would add the whole time limit to each of them.
SLOW_PAUSE_S = 300
# A strong model that failed outright is not asked again for anything during this time. The second
# attempt at a score comes seconds after the first. The fast models are left alone: an analysis
# sends many requests, too many for a backup's quota.
DOWN_PAUSE_S = 120


class FallbackProvider:
    """Asks the providers in order until one answers.

    Only a failure to get a reply moves on. A reply that does not fit the schema, even after the
    repair attempt, still fails the step loudly.

    An interactive prompt gets `interactive_timeout_s` from each model but the last, which has
    nobody behind it. If no strong model answers in that time, the fast ones are asked: a simpler
    question now is better than a good one after a minute. Scoring gets `scoring_timeout_s` from
    each strong model but the last, and never a fast one. A model that took longer than its limit
    is not asked such prompts for `slow_pause_s`.
    """

    def __init__(
        self,
        providers: Sequence[LLMProvider],
        interactive_timeout_s: float | None = None,
        scoring_timeout_s: float | None = None,
        slow_pause_s: float = SLOW_PAUSE_S,
    ) -> None:
        if not providers:
            raise ValueError("FallbackProvider needs at least one provider")
        self._providers = list(providers)
        self._interactive_timeout_s = interactive_timeout_s
        self._scoring_timeout_s = scoring_timeout_s
        self._slow_pause_s = slow_pause_s
        # Too slow for a question may still be fast enough for a score, hence the limit in the key
        self._slow_until: dict[tuple[tuple[int, ModelTier], float], float] = {}
        self._down_until: dict[tuple[int, ModelTier], float] = {}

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
        async def ask(index: int, tier: ModelTier) -> LLMResult[T]:
            return await self._providers[index].generate_json(
                prompt_id=prompt_id,
                system=system,
                user=user,
                schema=schema,
                model_tier=tier,
                temperature=temperature,
                context=context,
            )

        limit = self._limit_for(prompt_id)
        fast_too = limit is not None and prompt_id in INTERACTIVE_PROMPTS
        *first, last = self._models(model_tier, fast_too)
        for model in first:
            now = time.monotonic()
            if now < self._down_until.get(model, 0):
                continue
            if limit is not None and now < self._slow_until.get((model, limit), 0):
                continue
            deadline = asyncio.timeout(limit)
            try:
                async with deadline:
                    return await ask(*model)
            except (LLMQuotaError, RequestFailed) as exc:
                # Both say what failed without quoting anything that was sent
                if model[1] == "strong" and isinstance(exc, RequestFailed):
                    self._down_until[model] = time.monotonic() + DOWN_PAUSE_S
                logger.warning("%s: %s. Asking the backup.", prompt_id, exc)
            except TimeoutError:
                if limit is None or not deadline.expired():
                    raise
                self._slow_until[model, limit] = time.monotonic() + self._slow_pause_s
                logger.warning("%s: no reply within %s s. Asking the backup.", prompt_id, limit)
        return await ask(*last)

    def _limit_for(self, prompt_id: str) -> float | None:
        if len(self._providers) == 1:
            return None
        if prompt_id in INTERACTIVE_PROMPTS:
            return self._interactive_timeout_s
        return self._scoring_timeout_s if prompt_id == SCORING_PROMPT else None

    def _models(self, tier: ModelTier, fast_too: bool) -> list[tuple[int, ModelTier]]:
        """Which provider to ask for which of its models, in order."""
        order = range(len(self._providers))
        models: list[tuple[int, ModelTier]] = [(index, tier) for index in order]
        if fast_too and tier == "strong":
            models += [(index, "fast") for index in order]
        return models

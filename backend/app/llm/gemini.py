"""The only module that imports google.genai."""

import asyncio
import logging
import re
import time
from collections.abc import Awaitable, Callable, Iterator, Mapping, Sequence
from typing import Any

import httpx2
from google import genai
from google.genai import errors, types
from pydantic import BaseModel

from app.core.config import ModelPrice
from app.llm.provider import (
    EMBED_BATCH_SIZE,
    CallContext,
    CallRecord,
    CallRecorder,
    EmbedTask,
    LLMConfigError,
    LLMError,
    LLMQuotaError,
    LLMResult,
    ModelTier,
)
from app.llm.structured import Reply, RequestFailed, checked_json, cost_of

logger = logging.getLogger(__name__)

REQUEST_TIMEOUT_MS = 120_000
# How often one request may wait for the quota
QUOTA_WAITS = 5
# In an interview it gives up sooner: the candidate is waiting, and a step is cut off after 290 s
INTERVIEW_QUOTA_WAITS = 2
QUOTA_WAIT_S = 30.0  # when Gemini does not say how long
QUOTA_MARGIN_S = 2.0
MAX_QUOTA_WAIT_S = 90.0
RETRIED = [408, 500, 502, 503, 504, 529]  # by the SDK. 429 is left to the providers below.
DAILY_QUOTA_USED_UP = (
    "The Gemini key's free daily quota is used up. "
    "Try again tomorrow, or enable billing on the key."
)


def create_client(
    api_key: str,
    http_options: types.HttpOptions | None = None,
    attempts: int = 5,
    timeout_ms: int = REQUEST_TIMEOUT_MS,
) -> genai.Client:
    """A client that retries network errors and those in RETRIED with exponential backoff."""
    options = http_options or types.HttpOptions()
    options.timeout = timeout_ms
    options.retry_options = options.retry_options or types.HttpRetryOptions(attempts=attempts)
    options.retry_options.http_status_codes = RETRIED
    return genai.Client(api_key=api_key, vertexai=False, http_options=options)


def split_keys(text: str) -> list[str]:
    """One key, or several separated by commas, in the order given."""
    return list(dict.fromkeys(part.strip() for part in text.split(",") if part.strip()))


class KeyRing:
    """Several Gemini keys used in turn. A call that one key refuses for quota moves on."""

    def __init__(self, clients: Sequence[genai.Client]) -> None:
        if not clients:
            raise ValueError("KeyRing needs at least one client")
        self._clients = list(clients)
        self._next = 0

    @property
    def aio(self) -> "_AsyncApi":
        return _AsyncApi(self)

    async def _call(self, method: str, **kwargs: Any) -> Any:
        count = len(self._clients)
        start = self._next
        self._next = (start + 1) % count  # the next call starts with the next key
        for offset in range(count):
            client = self._clients[(start + offset) % count]
            try:
                return await getattr(client.aio.models, method)(**kwargs)
            except errors.APIError as exc:
                if exc.code != 429 or offset == count - 1:
                    raise
        raise AssertionError("unreachable: the loop returns or raises")


class _AsyncApi:
    def __init__(self, ring: KeyRing) -> None:
        self.models = _Models(ring)


class _Models:
    def __init__(self, ring: KeyRing) -> None:
        self._ring = ring

    async def generate_content(self, **kwargs: Any) -> Any:
        return await self._ring._call("generate_content", **kwargs)

    async def embed_content(self, **kwargs: Any) -> Any:
        return await self._ring._call("embed_content", **kwargs)


GeminiClient = genai.Client | KeyRing


class GeminiProvider:
    def __init__(
        self,
        client: GeminiClient,
        models: Mapping[ModelTier, str],
        prices: Mapping[str, ModelPrice],
        recorder: CallRecorder,
        thinking_level: str | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        quota_waits: int = QUOTA_WAITS,
    ) -> None:
        self._client = client
        self._quota_waits = quota_waits
        self._models = models
        self._prices = prices
        self._recorder = recorder
        self._thinking_level = thinking_level
        self._sleep = sleep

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
        model = self._models[model_tier]
        config = types.GenerateContentConfig(
            system_instruction=system,
            # Gemini 3.5+ ignores temperature; it still matters for older models
            temperature=temperature,
            response_mime_type="application/json",
            response_json_schema=schema.model_json_schema(),
            thinking_config=types.ThinkingConfig(
                thinking_level=types.ThinkingLevel(self._thinking_level.upper())
            )
            if self._thinking_level
            else None,
        )

        in_interview = context is not None and context.interview_id is not None
        limit = INTERVIEW_QUOTA_WAITS if in_interview else QUOTA_WAITS
        waits_left = min(limit, self._quota_waits)

        async def request(text: str) -> types.GenerateContentResponse:
            nonlocal waits_left
            while True:
                try:
                    return await self._client.aio.models.generate_content(
                        model=model, contents=text, config=config
                    )
                except (errors.APIError, httpx2.HTTPError) as exc:
                    delay = _quota_delay(exc)
                    if delay is None or not waits_left:
                        raise RequestFailed(_reason(exc)) from None
                waits_left -= 1
                logger.warning("Gemini quota of %s used up, waiting %.0f s", model, delay)
                await self._sleep(delay)

        async def send(text: str) -> Reply:
            response = await request(text)
            usage = response.usage_metadata or types.GenerateContentResponseUsageMetadata()
            return Reply(
                response.text or "",  # None when the reply was blocked
                usage.prompt_token_count or 0,
                # Thinking tokens are billed as output
                (usage.candidates_token_count or 0) + (usage.thoughts_token_count or 0),
            )

        return await checked_json(
            send,
            prompt_id=prompt_id,
            model=model,
            user=user,
            schema=schema,
            prices=self._prices,
            recorder=self._recorder,
            context=context,
        )


class GeminiEmbeddingProvider:
    def __init__(
        self,
        client: GeminiClient,
        model: str,
        dim: int,
        prices: Mapping[str, ModelPrice],
        recorder: CallRecorder,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._client = client
        self._model = model
        self._dim = dim
        self._prices = prices
        self._recorder = recorder
        self._sleep = sleep

    async def embed(self, texts: Sequence[str], task: EmbedTask) -> list[list[float]]:
        vectors: list[list[float]] = []
        for start in range(0, len(texts), EMBED_BATCH_SIZE):
            batch = texts[start : start + EMBED_BATCH_SIZE]
            vectors += self._vectors(await self._send_batch(batch, task), len(batch))
        return vectors

    async def verify_dimension(self) -> None:
        """Fail at startup, not halfway through an analysis, if EMBED_DIM is wrong."""
        try:
            # Not recorded: on a new install the worker starts before llm_calls exists
            response = await self._request(["dimension check"], "query")
        except (errors.APIError, httpx2.HTTPError) as exc:
            if isinstance(exc, errors.APIError) and exc.code == 429:
                # The worker has other work, and every batch is checked as well
                logger.warning("EMBED_DIM was not checked: the Gemini quota is used up")
                return
            raise self._failed(exc) from None
        self._vectors(response, 1)

    def _vectors(self, response: types.EmbedContentResponse, count: int) -> list[list[float]]:
        vectors = [embedding.values or [] for embedding in response.embeddings or []]
        if len(vectors) != count:
            raise LLMError(f"embed: sent {count} texts but got {len(vectors)} vectors")
        for vector in vectors:
            if len(vector) != self._dim:
                raise LLMConfigError(
                    f"EMBED_DIM is {self._dim} but {self._model} returned {len(vector)} values. "
                    "Fix EMBED_DIM, and migrate code_chunks.embedding to the same size."
                )
        return vectors

    async def _send_batch(
        self, texts: Sequence[str], task: EmbedTask
    ) -> types.EmbedContentResponse:
        """When the minute's quota is used up, wait as long as Gemini asks and send it again."""
        # Queries are mostly for the next question of an interview
        limit = QUOTA_WAITS if task == "document" else INTERVIEW_QUOTA_WAITS
        waits = 0
        while True:
            started = time.perf_counter()
            try:
                response = await self._request(texts, task)
            except (errors.APIError, httpx2.HTTPError) as exc:
                await self._record(started, 0, _reason(exc))
                delay = _quota_delay(exc)
                if delay is None or waits == limit:
                    raise self._failed(exc) from None
            else:
                await self._record(started, _tokens(response, texts))
                return response
            waits += 1
            logger.warning("Gemini embedding quota used up, waiting %.0f s", delay)
            await self._sleep(delay)

    async def _request(self, texts: Sequence[str], task: EmbedTask) -> types.EmbedContentResponse:
        return await self._client.aio.models.embed_content(
            model=self._model,
            # One Content per text: plain strings would be merged into a single vector
            contents=[
                types.Content(parts=[types.Part(text=_with_task(text, task))]) for text in texts
            ],
            config=types.EmbedContentConfig(output_dimensionality=self._dim),
        )

    async def _record(self, started: float, tokens: int, error: str | None = None) -> None:
        await self._recorder.record(
            CallRecord(
                prompt_id="embed",
                prompt_version=1,
                model=self._model,
                tokens_in=tokens,
                tokens_out=0,
                cost_usd=cost_of(self._prices, self._model, tokens, 0),
                latency_ms=round((time.perf_counter() - started) * 1000),
                ok=error is None,
                error=error,
            )
        )

    def _failed(self, exc: Exception) -> RequestFailed:
        return RequestFailed(f"embed: request to {self._model} failed: {_reason(exc)}")


def _tokens(response: types.EmbedContentResponse, texts: Sequence[str]) -> int:
    if response.usage_metadata and response.usage_metadata.prompt_token_count:
        return response.usage_metadata.prompt_token_count
    # Google counts about 4 characters to a token in English, and code has shorter tokens. For a
    # spending limit, a little too many is the safe side.
    return sum(map(len, texts)) // 3


def _reason(exc: Exception) -> str:
    """A status or an error type. The SDK's own message quotes the response body, and logs print
    causes, so errors made from this are raised `from None`."""
    return f"{exc.code} {exc.status}" if isinstance(exc, errors.APIError) else type(exc).__name__


def _quota_delay(exc: Exception) -> float | None:
    """Seconds until the quota allows another try, or None if `exc` is about something else."""
    if not isinstance(exc, errors.APIError) or exc.code != 429:
        return None
    if any("PerDay" in quota for quota in _find(exc.details, "quotaId")):
        raise LLMQuotaError(DAILY_QUOTA_USED_UP) from None
    asked = [
        float(delay.removesuffix("s"))
        for delay in _find(exc.details, "retryDelay")
        if re.fullmatch(r"\d+(\.\d+)?s", delay)
    ]
    return min(max(asked, default=QUOTA_WAIT_S) + QUOTA_MARGIN_S, MAX_QUOTA_WAIT_S)


def _find(node: object, key: str) -> Iterator[str]:
    """Every string stored under `key`, at any depth: the shape of error details can change."""
    if isinstance(node, dict):
        for name, value in node.items():
            if name == key and isinstance(value, str):
                yield value
            yield from _find(value, key)
    elif isinstance(node, list):
        for item in node:
            yield from _find(item, key)


def _with_task(text: str, task: EmbedTask) -> str:
    """gemini-embedding-2 reads the task from the text; it rejects the task_type field."""
    if task == "query":
        return f"task: search result | query: {text}"
    return f"title: none | text: {text}"

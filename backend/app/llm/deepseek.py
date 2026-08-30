"""DeepSeek chat models over the OpenAI-compatible API (https://api-docs.deepseek.com).

Embeddings are not here: DeepSeek documents no embedding model.
"""

import asyncio
import json
import random
from collections.abc import Awaitable, Callable, Mapping
from typing import Any

import httpx2
from pydantic import BaseModel, Field, ValidationError

from app.core.config import ModelPrice
from app.llm.provider import CallContext, CallRecorder, LLMResult, ModelTier
from app.llm.structured import Reply, RequestFailed, checked_json

BASE_URL = "https://api.deepseek.com"
CONNECT_TIMEOUT_S = 10
# For one reply, with every retry and wait. An interview turn can need two (a reply and its repair)
# and is locked for 300 s. A read timeout is no help: DeepSeek sends blank lines while we wait.
DEADLINE_S = 120
RETRY_DELAYS_S = (1.0, 2.0, 4.0, 8.0)
RETRY_STATUSES = {408, 429, 500, 502, 503, 504}
# Reasons to finish that are DeepSeek's doing, not the model's: the reply is incomplete
INTERRUPTED = {"insufficient_system_resource", "aborted"}
MEANING = {401: "the DeepSeek API key is wrong", 402: "the DeepSeek balance is empty"}
# Thinking is on by default. Our level maps to DeepSeek's effort (low/high/max), or turns it off.
_EFFORT = {"low": "low", "medium": "high", "high": "max", "xhigh": "max"}


class _Message(BaseModel):
    content: str | None = None


class _Choice(BaseModel):
    message: _Message
    finish_reason: str | None = None


class _Usage(BaseModel):
    prompt_tokens: int = 0
    completion_tokens: int = 0  # includes reasoning tokens


class _Completion(BaseModel):
    """The parts we read of a chat completion."""

    choices: list[_Choice] = Field(min_length=1)
    usage: _Usage | None = None


class _Temporary(RequestFailed):
    """Worth trying again in a moment."""


def _thinking_fields(level: str | None) -> dict[str, Any]:
    if level is None:
        return {}  # DeepSeek's default: thinking on, high effort
    if level == "minimal":
        return {"thinking": {"type": "disabled"}}
    return {"thinking": {"type": "enabled"}, "reasoning_effort": _EFFORT[level]}


class DeepSeekProvider:
    def __init__(
        self,
        client: httpx2.AsyncClient,
        models: Mapping[ModelTier, str],
        prices: Mapping[str, ModelPrice],
        recorder: CallRecorder,
        thinking_level: str | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._client = client
        self._models = models
        self._prices = prices
        self._recorder = recorder
        self._thinking = _thinking_fields(thinking_level)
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
        # JSON mode needs the word "json" in the prompt and enforces no schema, so we send ours
        system_text = (
            f"{system}\n\nReply with one JSON object only, matching this JSON Schema:\n"
            f"{json.dumps(schema.model_json_schema())}"
        )

        async def send(text: str) -> Reply:
            return await self._complete(
                {
                    "model": model,
                    "messages": [
                        {"role": "system", "content": system_text},
                        {"role": "user", "content": text},
                    ],
                    "response_format": {"type": "json_object"},
                    "temperature": temperature,
                    # No max_tokens: thinking counts towards it, so a low limit cuts off the reply
                    **self._thinking,
                }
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

    async def _complete(self, body: dict[str, Any]) -> Reply:
        """The first reply that DeepSeek finishes, within the deadline."""
        tokens_in = tokens_out = 0  # of interrupted replies too: they are billed
        reason = ""
        try:
            async with asyncio.timeout(DEADLINE_S):
                for delay in (*RETRY_DELAYS_S, None):
                    try:
                        reply = await self._post(body)
                    except RequestFailed as exc:
                        tokens_in += exc.tokens_in
                        tokens_out += exc.tokens_out
                        reason = exc.reason
                        if delay is None or not isinstance(exc, _Temporary):
                            break
                    else:
                        return Reply(
                            reply.text, tokens_in + reply.tokens_in, tokens_out + reply.tokens_out
                        )
                    await self._sleep(delay * random.uniform(1, 1.25))  # noqa: S311  not a secret
        except TimeoutError:
            last = f" (last failure: {reason})" if reason else ""
            reason = f"no reply within {DEADLINE_S} s{last}"
        raise RequestFailed(reason, tokens_in, tokens_out)

    async def _post(self, body: dict[str, Any]) -> Reply:
        """One request. Only its status is reported: the body may quote what we sent."""
        try:
            response = await self._client.post("/chat/completions", json=body)
        except httpx2.HTTPError as exc:
            raise _Temporary(type(exc).__name__) from exc
        status = response.status_code
        if status in RETRY_STATUSES:
            raise _Temporary(f"HTTP {status}")
        if not response.is_success:
            meaning = f": {MEANING[status]}" if status in MEANING else ""
            raise RequestFailed(f"HTTP {status}{meaning}")
        try:
            completion = _Completion.model_validate_json(response.content)
        except ValidationError:
            raise _Temporary("unreadable response") from None
        choice, usage = completion.choices[0], completion.usage or _Usage()
        if choice.finish_reason in INTERRUPTED:
            raise _Temporary(
                f"reply interrupted ({choice.finish_reason})",
                usage.prompt_tokens,
                usage.completion_tokens,
            )
        # JSON mode sometimes gives nothing or only blanks, which fail validation like bad JSON
        return Reply(choice.message.content or "", usage.prompt_tokens, usage.completion_tokens)


GROQ_BASE_URL = "https://api.groq.com/openai/v1"
OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"


def create_deepseek_client(
    api_key: str, transport: httpx2.AsyncBaseTransport | None = None, base_url: str = BASE_URL
) -> httpx2.AsyncClient:
    """A client for any service that speaks this request format: DeepSeek, Groq, OpenRouter."""
    return httpx2.AsyncClient(
        base_url=base_url,
        headers={"Authorization": f"Bearer {api_key}"},
        timeout=httpx2.Timeout(DEADLINE_S, connect=CONNECT_TIMEOUT_S),
        transport=transport,
    )

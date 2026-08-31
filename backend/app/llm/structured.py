"""The one place that checks a model's JSON reply.

A provider only sends text and hands back what came out. Validation, the single repair attempt
and the record of every attempt are the same for all of them.
"""

import asyncio
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from decimal import Decimal

from pydantic import BaseModel, ValidationError

from app.core.config import ModelPrice
from app.llm.prompting import load_prompt
from app.llm.provider import (
    CallContext,
    CallRecord,
    CallRecorder,
    LLMError,
    LLMOutputError,
    LLMQuotaError,
    LLMResult,
)

MAX_REPLIES = 2  # the first one and one repair
MILLION = Decimal(1_000_000)


@dataclass(frozen=True)
class Reply:
    text: str  # "" when there was none: it then fails validation like bad JSON
    tokens_in: int
    tokens_out: int  # includes thinking, which is billed as output


class RequestFailed(LLMError):
    """The request itself failed, so there is no reply to check.

    `reason` is stored and logged. It names a status or an error type and never quotes the
    response body, which can contain candidate data.
    """

    def __init__(self, reason: str, tokens_in: int = 0, tokens_out: int = 0) -> None:
        super().__init__(reason)
        self.reason = reason
        # Spent on replies that were cut short, which are billed all the same
        self.tokens_in = tokens_in
        self.tokens_out = tokens_out


Send = Callable[[str], Awaitable[Reply]]


async def checked_json[T: BaseModel](
    send: Send,
    *,
    prompt_id: str,
    model: str,
    user: str,
    schema: type[T],
    prices: Mapping[str, ModelPrice],
    recorder: CallRecorder,
    context: CallContext | None,
) -> LLMResult[T]:
    """Validate the reply to `user`. If it does not match, ask once more with what was wrong."""
    version = load_prompt(prompt_id).version

    async def record(started: float, tokens_in: int, tokens_out: int, error: str | None) -> None:
        await recorder.record(
            CallRecord(
                prompt_id=prompt_id,
                prompt_version=version,
                model=model,
                tokens_in=tokens_in,
                tokens_out=tokens_out,
                cost_usd=cost_of(prices, model, tokens_in, tokens_out),
                latency_ms=round((time.perf_counter() - started) * 1000),
                ok=error is None,
                error=error,
                context=context or CallContext(),
            )
        )

    text, problem = user, ""
    for _ in range(MAX_REPLIES):
        started = time.perf_counter()
        try:
            reply = await send(text)
        except LLMQuotaError:
            await record(started, 0, 0, "daily quota used up")
            raise
        except RequestFailed as exc:
            await record(started, exc.tokens_in, exc.tokens_out, exc.reason)
            raise RequestFailed(f"{prompt_id}: request to {model} failed: {exc.reason}") from exc
        except asyncio.CancelledError:
            # Whoever was waiting has turned to a backup, or gone. The log should still show it.
            await record(started, 0, 0, "given up before a reply came")
            raise
        try:
            data = schema.model_validate_json(reply.text)
        except ValidationError as exc:
            problem = describe(exc)
            await record(started, reply.tokens_in, reply.tokens_out, problem)
            text = (
                f"{user}\n\nYour previous reply was rejected because it did not match the schema:\n"
                f"{problem}\nReply again with corrected JSON only."
            )
            continue
        await record(started, reply.tokens_in, reply.tokens_out, None)
        return LLMResult(
            data=data,
            prompt_id=prompt_id,
            prompt_version=version,
            model=model,
            tokens_in=reply.tokens_in,
            tokens_out=reply.tokens_out,
        )
    # Raised out here so that logs do not print the ValidationError, which quotes the reply
    raise LLMOutputError(f"{prompt_id}: {problem}")


def cost_of(
    prices: Mapping[str, ModelPrice], model: str, tokens_in: int, tokens_out: int
) -> Decimal | None:
    price = prices.get(model)
    if price is None:
        return None
    return (price.input * tokens_in + price.output * tokens_out) / MILLION


def describe(error: ValidationError) -> str:
    """Field paths and messages only: the rejected values may contain candidate data."""
    issues = error.errors(include_url=False, include_input=False, include_context=False)
    return "; ".join(f"{'.'.join(map(str, i['loc'])) or 'reply'}: {i['msg']}" for i in issues)

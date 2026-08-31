"""The check every provider's replies go through, with a scripted model in place of a provider."""

import traceback
from decimal import Decimal
from uuid import uuid4

import pytest
from pydantic import BaseModel

from app.core.config import ModelPrice
from app.llm.fake import FakeLLMProvider
from app.llm.prompting import load_prompt
from app.llm.provider import CallContext, CallRecord, LLMOutputError, LLMResult
from app.llm.structured import Reply, RequestFailed, checked_json, cost_of

PRICES = {"a-model": ModelPrice(input=Decimal(1), output=Decimal(10))}
GOOD = Reply('{"score": 3}', tokens_in=1000, tokens_out=200)


class Rating(BaseModel):
    score: int


class Recorder:
    def __init__(self) -> None:
        self.calls: list[CallRecord] = []

    async def record(self, call: CallRecord) -> None:
        self.calls.append(call)


class Model:
    """Gives scripted replies in order and keeps what it was asked."""

    def __init__(self, *replies: Reply | RequestFailed) -> None:
        self._replies = list(replies)
        self.asked: list[str] = []

    async def send(self, text: str) -> Reply:
        self.asked.append(text)
        reply = self._replies.pop(0)
        if isinstance(reply, RequestFailed):
            raise reply
        return reply


async def rate(
    model: Model, recorder: Recorder, context: CallContext | None = None
) -> LLMResult[Rating]:
    return await checked_json(
        model.send,
        prompt_id="resume_parse",
        model="a-model",
        user="Rate this.",
        schema=Rating,
        prices=PRICES,
        recorder=recorder,
        context=context,
    )


async def test_a_good_reply_is_returned_and_recorded() -> None:
    model, recorder, context = Model(GOOD), Recorder(), CallContext(repo_id=uuid4())
    result = await rate(model, recorder, context)

    version = load_prompt("resume_parse").version
    assert result == LLMResult(Rating(score=3), "resume_parse", version, "a-model", 1000, 200)
    assert model.asked == ["Rate this."]
    [call] = recorder.calls
    assert (call.prompt_id, call.prompt_version, call.model) == ("resume_parse", version, "a-model")
    assert (call.ok, call.error, call.tokens_in, call.tokens_out) == (True, None, 1000, 200)
    assert call.cost_usd == Decimal("0.003")  # 1000 * 1/1M + 200 * 10/1M
    assert call.context == context


async def test_a_bad_reply_is_sent_back_with_what_was_wrong() -> None:
    model, recorder = Model(Reply('{"score": "high"}', 10, 1), GOOD), Recorder()
    result = await rate(model, recorder)

    assert result.data.score == 3
    prompt, repair = model.asked
    assert repair.startswith(prompt)
    assert "score: Input should be a valid integer" in repair
    assert [(call.ok, call.tokens_in) for call in recorder.calls] == [(False, 10), (True, 1000)]


async def test_only_one_repair_is_tried() -> None:
    model, recorder = Model(Reply("", 10, 1), Reply("[]", 10, 1), GOOD), Recorder()
    with pytest.raises(LLMOutputError, match="resume_parse: reply: Input should be"):
        await rate(model, recorder)
    assert len(model.asked) == 2
    assert [call.ok for call in recorder.calls] == [False, False]


async def test_a_failed_request_is_recorded_with_what_it_cost() -> None:
    model, recorder = Model(RequestFailed("HTTP 503", tokens_in=1000, tokens_out=200)), Recorder()
    with pytest.raises(RequestFailed, match="resume_parse: request to a-model failed: HTTP 503"):
        await rate(model, recorder)
    [call] = recorder.calls
    assert (call.ok, call.error) == (False, "HTTP 503")
    assert (call.tokens_in, call.tokens_out, call.cost_usd) == (1000, 200, Decimal("0.003"))


async def test_rejected_values_stay_out_of_records_errors_and_logs() -> None:
    bad, recorder = Reply('{"score": "asha@example.com"}', 1, 1), Recorder()
    with pytest.raises(LLMOutputError) as error:
        await rate(Model(bad, bad), recorder)
    logged = "".join(traceback.format_exception(error.value))
    assert "valid integer" in logged
    assert "asha" not in logged
    assert "asha" not in str(recorder.calls)


async def test_the_fake_provider_hides_rejected_values_too() -> None:
    recorder = Recorder()
    llm = FakeLLMProvider({"resume_parse": [{"score": "asha@example.com"}]}, recorder)
    with pytest.raises(LLMOutputError, match="valid integer") as error:
        await llm.generate_json(
            prompt_id="resume_parse", system="", user="", schema=Rating, model_tier="fast"
        )
    assert "asha" not in "".join(traceback.format_exception(error.value))
    assert "asha" not in str(recorder.calls)


def test_a_model_without_a_price_has_no_cost() -> None:
    assert cost_of(PRICES, "another-model", 1000, 1000) is None

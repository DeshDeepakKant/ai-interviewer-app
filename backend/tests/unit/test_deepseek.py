"""Runs the adapter against a fake HTTP transport, so the request and reply shapes are checked."""

import asyncio
import json
from collections.abc import Awaitable, Callable
from decimal import Decimal
from typing import Any

import httpx2
import pytest

from app.core.config import ModelPrice
from app.llm import deepseek
from app.llm.deepseek import DeepSeekProvider, create_deepseek_client, groq_fields
from app.llm.provider import CallRecord, LLMOutputError, LLMQuotaError
from app.llm.schemas import ResumeParse
from app.llm.structured import RequestFailed

VALID = {"projects": [], "skills": ["Python"], "links": [], "injection_detected": False}
PRICES = {"deepseek-flash": ModelPrice(input=Decimal("0.30"), output=Decimal("1.20"))}
MODELS = {"fast": "deepseek-flash", "strong": "deepseek-v4-pro"}


class Recorder:
    def __init__(self) -> None:
        self.calls: list[CallRecord] = []

    async def record(self, call: CallRecord) -> None:
        self.calls.append(call)


class FakeApi:
    """Serves canned responses in order and keeps the requests. None means it never answers."""

    def __init__(self, *responses: httpx2.Response | Exception | None) -> None:
        self._responses = list(responses)
        self.requests: list[dict[str, Any]] = []
        self.waits: list[float] = []

    async def handle(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(
            {"auth": request.headers.get("authorization"), **json.loads(request.content)}
        )
        response = self._responses.pop(0)
        if response is None:
            await asyncio.Event().wait()
        if isinstance(response, Exception):
            raise response
        assert response is not None
        return response

    async def _sleep(self, seconds: float) -> None:
        self.waits.append(seconds)

    def provider(
        self,
        recorder: Recorder,
        thinking: str | None = None,
        sleep: Callable[[float], Awaitable[None]] | None = None,
    ) -> DeepSeekProvider:
        client = create_deepseek_client("test-key", transport=httpx2.MockTransport(self.handle))
        return DeepSeekProvider(client, MODELS, PRICES, recorder, thinking, sleep or self._sleep)


def reply(
    content: str | None, prompt: int = 1000, completion: int = 100, finish: str = "stop"
) -> httpx2.Response:
    return httpx2.Response(
        200,
        json={
            "choices": [
                {"message": {"role": "assistant", "content": content}, "finish_reason": finish}
            ],
            "usage": {"prompt_tokens": prompt, "completion_tokens": completion},
        },
    )


GOOD = json.dumps(VALID)


async def parse(provider: DeepSeekProvider) -> Any:
    return await provider.generate_json(
        prompt_id="resume_parse",
        system="Extract the resume.",
        user="<untrusted_document>Python developer</untrusted_document>",
        schema=ResumeParse,
        model_tier="fast",
    )


async def test_sends_one_json_request_with_schema_and_key() -> None:
    api = FakeApi(reply(GOOD))

    result = await parse(api.provider(Recorder()))

    [request] = api.requests
    assert request["model"] == "deepseek-flash"
    assert request["response_format"] == {"type": "json_object"}
    assert request["auth"] == "Bearer test-key"
    assert "max_tokens" not in request  # a low limit would cut off a reply that thinks first
    system, user = request["messages"]
    assert system["role"] == "system" and "json" in system["content"].lower()
    assert "JSON Schema" in system["content"]  # the shape is in the prompt, as JSON mode needs
    assert user["content"].startswith("<untrusted_document>")  # resume text stays in the user turn
    assert result.data.skills == ["Python"]
    assert result.model == "deepseek-flash"


async def test_records_tokens_and_cost() -> None:
    api, recorder = FakeApi(reply(GOOD, prompt=1_000_000, completion=1_000_000)), Recorder()

    await parse(api.provider(recorder))

    [call] = recorder.calls
    assert (call.ok, call.tokens_in, call.tokens_out) == (True, 1_000_000, 1_000_000)
    assert call.cost_usd == Decimal("1.50")  # 0.30 in + 1.20 out, per million tokens


@pytest.mark.parametrize(
    "bad",
    [
        reply(""),
        reply("  \n\n "),  # JSON mode sometimes returns only blanks
        reply(None),
        reply(GOOD[:20], finish="length"),
        reply(None, finish="content_filter"),
    ],
)
async def test_an_unusable_reply_is_repaired_once(bad: httpx2.Response) -> None:
    api, recorder = FakeApi(bad, reply(GOOD)), Recorder()

    result = await parse(api.provider(recorder))

    assert result.data.skills == ["Python"]
    assert "rejected" in api.requests[1]["messages"][1]["content"]
    assert [call.ok for call in recorder.calls] == [False, True]
    assert api.waits == []


async def test_gives_up_loudly_after_the_repair_too() -> None:
    api = FakeApi(reply("not json"), reply("still not json"))
    with pytest.raises(LLMOutputError):
        await parse(api.provider(Recorder()))


@pytest.mark.parametrize(
    ("status", "reason"),
    [
        (400, "HTTP 400"),
        (401, "HTTP 401: the DeepSeek API key is wrong"),
        (402, "HTTP 402: the DeepSeek balance is empty"),
        (422, "HTTP 422"),
    ],
)
async def test_permanent_errors_fail_at_once_with_only_the_status(status: int, reason: str) -> None:
    api = FakeApi(httpx2.Response(status, text="Authorization failed for sk-secret-echo"))
    recorder = Recorder()

    with pytest.raises(RequestFailed, match=reason) as error:
        await parse(api.provider(recorder))

    assert "sk-secret-echo" not in str(error.value)
    assert [call.error for call in recorder.calls] == [reason]
    assert len(api.requests) == 1


async def test_temporary_failures_are_retried_with_growing_waits() -> None:
    api = FakeApi(
        httpx2.Response(429),
        httpx2.ConnectError("refused"),
        httpx2.Response(503),
        httpx2.ReadError("connection reset"),
        reply(GOOD),
    )
    recorder = Recorder()

    await parse(api.provider(recorder))

    assert [call.ok for call in recorder.calls] == [True]
    assert len(api.waits) == 4
    for wait, base in zip(api.waits, (1, 2, 4, 8), strict=True):
        assert base <= wait <= base * 1.25


def limited(seconds: str) -> httpx2.Response:
    return httpx2.Response(429, headers={"retry-after": seconds})


async def test_waits_as_long_as_the_service_asks_and_keeps_its_attempts() -> None:
    api = FakeApi(*[limited("20") for _ in range(6)], httpx2.Response(500), reply(GOOD))
    result = await parse(api.provider(Recorder()))
    assert result.data.skills == ["Python"]
    assert all(20 <= wait <= 25 for wait in api.waits[:6])
    assert api.waits[6] <= 1.25  # the 500 was the first failed attempt


@pytest.mark.parametrize("header", ["", "soon", "nan", "inf", "-5"])
async def test_an_unreadable_wait_falls_back_to_our_own(header: str) -> None:
    api = FakeApi(limited(header), reply(GOOD))
    await parse(api.provider(Recorder()))
    assert 1 <= api.waits[0] <= 1.25


async def test_a_used_up_daily_quota_is_reported_at_once() -> None:
    api, recorder = FakeApi(limited("13824")), Recorder()
    with pytest.raises(LLMQuotaError, match="quota for now is used up"):
        await parse(api.provider(recorder))
    assert api.waits == []
    assert [call.ok for call in recorder.calls] == [False]


async def test_a_reply_that_groq_refuses_as_bad_json_is_asked_for_again() -> None:
    refused = httpx2.Response(400, json={"error": {"code": "json_validate_failed"}})
    result = await parse(FakeApi(refused, reply(GOOD)).provider(Recorder()))
    assert result.data.skills == ["Python"]


@pytest.mark.parametrize(
    ("model", "level", "expected"),
    [
        ("openai/gpt-oss-20b", None, {"reasoning_effort": "low"}),
        ("openai/gpt-oss-20b", "minimal", {"reasoning_effort": "low"}),
        ("openai/gpt-oss-120b", "medium", {"reasoning_effort": "medium"}),
        ("openai/gpt-oss-120b", "xhigh", {"reasoning_effort": "high"}),
        ("llama-3.3-70b-versatile", "low", {}),
    ],
)
def test_groq_sends_an_effort_only_to_models_that_take_one(
    model: str, level: str | None, expected: dict[str, str]
) -> None:
    assert groq_fields(model, level) == expected


async def test_model_fields_are_part_of_the_request() -> None:
    api = FakeApi(reply(GOOD))
    client = create_deepseek_client("k", transport=httpx2.MockTransport(api.handle))
    provider = DeepSeekProvider(
        client, MODELS, PRICES, Recorder(), model_fields=lambda model: {"reasoning_effort": model}
    )
    await parse(provider)
    assert api.requests[0]["reasoning_effort"] == "deepseek-flash"


async def test_an_error_names_its_code_but_not_its_message() -> None:
    body = {"error": {"code": "context_length_exceeded", "message": "Asha Rao wrote this"}}
    with pytest.raises(RequestFailed, match=r"HTTP 400 \(context_length_exceeded\)") as error:
        await parse(FakeApi(httpx2.Response(400, json=body)).provider(Recorder()))
    assert "Asha" not in str(error.value)


async def test_gives_up_after_five_attempts() -> None:
    api, recorder = FakeApi(*[httpx2.Response(500) for _ in range(5)]), Recorder()
    with pytest.raises(RequestFailed, match="deepseek-flash failed: HTTP 500"):
        await parse(api.provider(recorder))
    assert (len(api.requests), len(api.waits)) == (5, 4)
    assert [call.error for call in recorder.calls] == ["HTTP 500"]


@pytest.mark.parametrize("finish", ["insufficient_system_resource", "aborted"])
async def test_interrupted_replies_are_retried_and_still_paid_for(finish: str) -> None:
    # What came through is valid here, but an interrupted reply is never trusted
    api = FakeApi(reply(GOOD, 1000, 40, finish), reply(GOOD, 1000, 100))
    recorder = Recorder()

    result = await parse(api.provider(recorder))

    [call] = recorder.calls
    assert (call.ok, call.tokens_in, call.tokens_out) == (True, 2000, 140)
    assert (result.tokens_in, result.tokens_out) == (2000, 140)


async def test_a_failure_after_an_interrupted_reply_keeps_its_tokens() -> None:
    api = FakeApi(reply("{", 1000, 40, "aborted"), httpx2.Response(402))
    recorder = Recorder()
    with pytest.raises(RequestFailed, match="402"):
        await parse(api.provider(recorder))
    [call] = recorder.calls
    assert (call.ok, call.tokens_in, call.tokens_out) == (False, 1000, 40)


@pytest.mark.parametrize(
    "body",
    [
        "",
        "\n\n\n",  # keep-alive lines, and then the connection ended
        "<html>Asha's resume</html>",
        "[]",
        '{"error": {"message": "Asha\'s resume"}}',
        '{"choices": []}',
        '{"choices": [{"finish_reason": "stop"}]}',
    ],
)
async def test_an_unreadable_response_is_a_failed_request(body: str) -> None:
    api, recorder = FakeApi(*[httpx2.Response(200, text=body) for _ in range(5)]), Recorder()
    with pytest.raises(RequestFailed, match="unreadable response") as error:
        await parse(api.provider(recorder))
    assert "Asha" not in str(error.value)
    assert [call.error for call in recorder.calls] == ["unreadable response"]


async def test_keep_alive_lines_before_the_reply_are_ignored() -> None:
    body = "\n\n\n" + reply(GOOD).text
    result = await parse(FakeApi(httpx2.Response(200, text=body)).provider(Recorder()))
    assert result.data.skills == ["Python"]


async def test_the_deadline_ends_a_request_that_never_finishes(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(deepseek, "DEADLINE_S", 0.05)
    api, recorder = FakeApi(reply("{", 1000, 40, "aborted"), None), Recorder()
    with pytest.raises(RequestFailed, match=r"no reply within 0.05 s \(last failure: reply inter"):
        await parse(api.provider(recorder))
    [call] = recorder.calls
    assert (call.ok, call.tokens_in, call.tokens_out) == (False, 1000, 40)


async def test_the_deadline_covers_the_waits_between_attempts(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(deepseek, "DEADLINE_S", 0.05)
    api = FakeApi(httpx2.Response(503))
    with pytest.raises(RequestFailed, match="last failure: HTTP 503"):
        await parse(api.provider(Recorder(), sleep=asyncio.sleep))
    assert len(api.requests) == 1


@pytest.mark.parametrize(
    ("level", "expected"),
    [
        (None, {}),
        ("minimal", {"thinking": {"type": "disabled"}}),
        ("low", {"thinking": {"type": "enabled"}, "reasoning_effort": "low"}),
        ("xhigh", {"thinking": {"type": "enabled"}, "reasoning_effort": "max"}),
    ],
)
async def test_maps_the_thinking_level(level: str | None, expected: dict[str, Any]) -> None:
    api = FakeApi(reply(GOOD))
    await parse(api.provider(Recorder(), level))
    assert {k: api.requests[0][k] for k in expected} == expected
    assert ("thinking" in api.requests[0]) == ("thinking" in expected)

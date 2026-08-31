"""Runs the real SDK against a fake HTTP transport, so request shapes are checked too."""

import asyncio
import json
import logging
import traceback
from collections.abc import Awaitable, Callable
from decimal import Decimal
from typing import Any
from uuid import uuid4

import httpx2
import pytest
from google.genai import types

from app.core.config import ModelPrice, Settings
from app.llm.factory import build_embeddings, build_llm
from app.llm.gemini import (
    GeminiEmbeddingProvider,
    GeminiProvider,
    create_client,
)
from app.llm.prompting import load_prompt
from app.llm.provider import (
    CallContext,
    CallRecord,
    EmbedTask,
    LLMConfigError,
    LLMError,
    LLMOutputError,
    LLMQuotaError,
    LLMResult,
)
from app.llm.schemas import ResumeParse

VALID = {"projects": [], "skills": ["Python"], "links": [], "injection_detected": False}
PRICES = {"fast-model": ModelPrice(input=Decimal("0.30"), output=Decimal("2.50"))}


class Recorder:
    def __init__(self) -> None:
        self.calls: list[CallRecord] = []

    async def record(self, call: CallRecord) -> None:
        self.calls.append(call)


class FakeApi:
    """Serves canned responses in order and keeps the requests."""

    def __init__(self, *responses: httpx2.Response | Exception) -> None:
        self._responses = list(responses)
        self.requests: list[dict[str, Any]] = []
        options = types.HttpOptions(
            httpx_async_client=httpx2.AsyncClient(transport=httpx2.MockTransport(self._handle)),
            retry_options=types.HttpRetryOptions(attempts=3, initial_delay=0.001, jitter=0.001),
        )
        self.client = create_client("test-key", options)

    def _handle(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append({"url": str(request.url), **json.loads(request.content)})
        response = self._responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


def reply(content: object, **usage: int) -> httpx2.Response:
    text = content if isinstance(content, str) else json.dumps(content)
    counts = {"promptTokenCount": 1000, "candidatesTokenCount": 100, "thoughtsTokenCount": 300}
    return httpx2.Response(
        200,
        json={
            "candidates": [{"content": {"role": "model", "parts": [{"text": text}]}}],
            "usageMetadata": counts | usage,
        },
    )


def failure(code: int) -> httpx2.Response:
    return httpx2.Response(code, json={"error": {"code": code, "status": "X", "message": "no"}})


async def generate(
    api: FakeApi,
    recorder: Recorder,
    context: CallContext | None = None,
    level: str | None = None,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> LLMResult[ResumeParse]:
    models = {"fast": "fast-model", "strong": "strong-model"}
    provider = GeminiProvider(api.client, models, PRICES, recorder, level, sleep)
    prompt = load_prompt("resume_parse")
    return await provider.generate_json(
        prompt_id=prompt.id,
        system=prompt.system,
        user="resume text",
        schema=ResumeParse,
        model_tier="fast",
        context=context,
    )


async def test_success_validates_and_records_cost_including_thinking() -> None:
    api, recorder = FakeApi(reply(VALID)), Recorder()
    context = CallContext(interview_id=uuid4())
    result = await generate(api, recorder, context, level="low")

    assert result.data.skills == ["Python"]
    [call] = recorder.calls
    assert (call.ok, call.tokens_in, call.tokens_out) == (True, 1000, 400)
    assert call.cost_usd == Decimal("0.0013")  # 1000 * 0.30/1M + 400 * 2.50/1M
    assert call.context == context

    [request] = api.requests
    config = request["generationConfig"]
    assert "models/fast-model:generateContent" in request["url"]
    assert config["responseMimeType"] == "application/json"
    assert config["responseJsonSchema"]["title"] == "ResumeParse"
    assert list(config["thinkingConfig"].values()) == ["LOW"]
    assert "interview system" in request["systemInstruction"]["parts"][0]["text"]
    assert "resume text" not in json.dumps(request["systemInstruction"])


async def test_invalid_reply_is_repaired_once_with_the_error() -> None:
    api, recorder = FakeApi(reply({"skills": "Python"}), reply(VALID)), Recorder()
    result = await generate(api, recorder)

    assert result.data.skills == ["Python"]
    assert [call.ok for call in recorder.calls] == [False, True]
    repair = api.requests[1]["contents"][0]["parts"][0]["text"]
    assert "projects: Field required" in repair


async def test_second_invalid_reply_fails_loudly() -> None:
    api, recorder = FakeApi(reply("not json"), reply("still not json")), Recorder()
    with pytest.raises(LLMOutputError):
        await generate(api, recorder)
    assert [call.ok for call in recorder.calls] == [False, False]


async def test_blocked_reply_without_text_counts_as_invalid() -> None:
    blocked = {"candidates": [{"finishReason": "SAFETY"}]}
    api = FakeApi(httpx2.Response(200, json=blocked), httpx2.Response(200, json=blocked))
    with pytest.raises(LLMOutputError):
        await generate(api, Recorder())


async def test_server_errors_are_retried() -> None:
    api, recorder = FakeApi(failure(500), failure(503), reply(VALID)), Recorder()
    await generate(api, recorder)
    assert len(api.requests) == 3
    assert [call.ok for call in recorder.calls] == [True]


async def test_client_errors_are_not_retried() -> None:
    api, recorder = FakeApi(failure(400)), Recorder()
    with pytest.raises(LLMError, match="400"):
        await generate(api, recorder)
    assert len(api.requests) == 1
    assert recorder.calls[0].error == "400 X"


async def test_network_errors_are_failed_requests() -> None:
    api, recorder = FakeApi(httpx2.ReadError("connection reset")), Recorder()
    with pytest.raises(LLMError, match="fast-model failed: ReadError"):
        await generate(api, recorder)
    assert recorder.calls[0].error == "ReadError"


async def test_error_bodies_stay_out_of_the_logs() -> None:
    body = {"error": {"code": 400, "status": "X", "message": "private words"}}
    with pytest.raises(LLMError) as error:
        await generate(FakeApi(httpx2.Response(400, json=body)), Recorder())
    assert "private words" not in "".join(traceback.format_exception(error.value))


def embeddings(
    api: FakeApi,
    dim: int = 4,
    recorder: Recorder | None = None,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> GeminiEmbeddingProvider:
    prices = {"gemini-embedding-2": ModelPrice(input=Decimal("0.20"), output=Decimal(0))}
    return GeminiEmbeddingProvider(
        api.client, "gemini-embedding-2", dim, prices, recorder or Recorder(), sleep
    )


def vectors(count: int, dim: int) -> httpx2.Response:
    return httpx2.Response(200, json={"embeddings": [{"values": [0.5] * dim}] * count})


async def test_embeddings_are_batched_one_content_per_text() -> None:
    api = FakeApi(vectors(45, 4), vectors(1, 4))
    provider = embeddings(api, 4)
    result = await provider.embed([f"text {i}" for i in range(46)], "document")

    assert len(result) == 46
    first = api.requests[0]["requests"]
    assert len(first) == 45
    assert first[0]["content"]["parts"][0]["text"] == "title: none | text: text 0"
    assert first[0]["outputDimensionality"] == 4


async def test_wrong_embedding_dimension_gives_a_clear_error() -> None:
    api = FakeApi(vectors(1, 3072))
    with pytest.raises(LLMConfigError, match="EMBED_DIM is 768 but gemini-embedding-2 returned"):
        await embeddings(api, 768).verify_dimension()


PER_MINUTE = "EmbedContentRequestsPerMinutePerUserPerProjectPerModel-FreeTier"
PER_DAY = "EmbedContentRequestsPerDayPerUserPerProjectPerModel-FreeTier"


def quota_error(quota: str = PER_MINUTE, delay: str = "37s") -> httpx2.Response:
    """What the free tier answers once its quota is used up."""
    details = [
        {
            "@type": "type.googleapis.com/google.rpc.QuotaFailure",
            "violations": [{"quotaId": quota, "quotaValue": "100"}],
        },
        {"@type": "type.googleapis.com/google.rpc.RetryInfo", "retryDelay": delay},
    ]
    error = {"code": 429, "status": "RESOURCE_EXHAUSTED", "message": "private words"}
    return httpx2.Response(429, json={"error": error | {"details": details}})


def embedder(
    *responses: httpx2.Response, recorder: Recorder | None = None
) -> tuple[GeminiEmbeddingProvider, FakeApi, list[float]]:
    """A provider for vectors of 4 values, what it sends, and how long it waits."""
    api = FakeApi(*responses)
    waits: list[float] = []

    async def sleep(seconds: float) -> None:
        waits.append(seconds)

    return embeddings(api, recorder=recorder, sleep=sleep), api, waits


async def test_a_used_up_minute_is_waited_out(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    provider, api, waits = embedder(vectors(45, 4), quota_error(delay="37s"), vectors(5, 4))
    result = await provider.embed([f"text {i}" for i in range(50)], "document")

    assert len(result) == 50
    assert waits == [39]  # as long as Gemini asked, and 2 s more
    assert api.requests[1] == api.requests[2]  # only the refused batch is sent again
    assert "waiting 39 s" in caplog.text
    assert "text 45" not in caplog.text


@pytest.mark.parametrize(
    ("body", "wait"),
    [
        ({"error": {"details": [{"retryDelay": "12.5s"}]}}, 14.5),
        ({"error": {"details": [{"retryDelay": "3600s"}]}}, 90),  # never longer than this at once
        ({"error": {"details": [{"retryDelay": "soon"}]}}, 32),
        ({"error": {"details": [None, {"retryDelay": 5, "violations": "x"}]}}, 32),
        ({"error": {"details": "busy"}}, 32),
        ({"error": {"code": 429}}, 32),
        ({}, 32),
        ([1, 2], 32),
    ],
)
async def test_error_details_of_any_shape_give_a_wait(body: object, wait: float) -> None:
    provider, _, waits = embedder(httpx2.Response(429, json=body), vectors(1, 4))
    assert len(await provider.embed(["text"], "document")) == 1
    assert waits == [wait]


@pytest.mark.parametrize(("task", "tries"), [("document", 6), ("query", 3)])
async def test_a_quota_that_stays_used_up_is_an_error(task: EmbedTask, tries: int) -> None:
    provider, api, waits = embedder(*[quota_error() for _ in range(tries)])
    with pytest.raises(LLMError, match="429 RESOURCE_EXHAUSTED") as error:
        await provider.embed(["text"], task)
    assert (len(api.requests), len(waits)) == (tries, tries - 1)
    assert "private words" not in "".join(traceback.format_exception(error.value))


async def test_a_used_up_day_fails_at_once_and_says_what_to_do() -> None:
    provider, api, waits = embedder(quota_error(PER_DAY))
    with pytest.raises(LLMQuotaError, match="Try again tomorrow, or enable billing"):
        await provider.embed(["text"], "document")
    assert (len(api.requests), waits) == (1, [])


@pytest.mark.parametrize("quota", [PER_MINUTE, PER_DAY])
async def test_a_used_up_quota_does_not_keep_the_worker_from_starting(quota: str) -> None:
    provider, api, waits = embedder(quota_error(quota))
    await provider.verify_dimension()
    assert (len(api.requests), waits) == (1, [])


async def test_every_embedding_request_is_recorded_with_its_cost() -> None:
    usage = {"usageMetadata": {"promptTokenCount": 1000}}
    counted = httpx2.Response(200, json=vectors(45, 4).json() | usage)
    recorder = Recorder()
    provider, _, _ = embedder(counted, quota_error(), vectors(1, 4), recorder=recorder)
    await provider.embed(["x" * 300] * 46, "document")

    assert {(c.prompt_id, c.prompt_version, c.model, c.tokens_out) for c in recorder.calls} == {
        ("embed", 1, "gemini-embedding-2", 0)
    }
    assert [(c.ok, c.error, c.tokens_in, c.cost_usd) for c in recorder.calls] == [
        (True, None, 1000, Decimal("0.0002")),
        (False, "429 RESOURCE_EXHAUSTED", 0, 0),
        (True, None, 100, Decimal("0.00002")),  # no usage in this reply: guessed from the length
    ]


async def test_the_startup_check_needs_no_database() -> None:
    """On a new install the worker starts before the migrations have made llm_calls."""
    recorder = Recorder()
    provider, api, _ = embedder(vectors(1, 4), recorder=recorder)
    await provider.verify_dimension()
    assert (len(api.requests), recorder.calls) == (1, [])


async def test_other_embedding_failures_are_not_waited_out() -> None:
    provider, api, waits = embedder(failure(503), failure(400))
    with pytest.raises(LLMError, match="400 X"):
        await provider.embed(["text"], "document")
    assert (len(api.requests), waits) == (2, [])  # the SDK itself retries a 503


async def test_a_model_waits_for_its_quota_too() -> None:
    """The free tier takes a few requests a minute, and one analysis makes about thirty."""
    waits: list[float] = []

    async def sleep(seconds: float) -> None:
        waits.append(seconds)

    api, recorder = FakeApi(quota_error(delay="20s"), reply(VALID)), Recorder()
    await generate(api, recorder, sleep=sleep)
    assert waits == [22]
    assert [call.ok for call in recorder.calls] == [True]


@pytest.mark.parametrize(
    ("context", "waits"),
    [(CallContext(repo_id=uuid4()), 5), (CallContext(interview_id=uuid4()), 2)],
)
async def test_a_model_gives_up_sooner_in_an_interview(context: CallContext, waits: int) -> None:
    waited: list[float] = []

    async def sleep(seconds: float) -> None:
        waited.append(seconds)

    api = FakeApi(*[quota_error() for _ in range(waits + 1)])
    with pytest.raises(LLMError, match="429 RESOURCE_EXHAUSTED"):
        await generate(api, Recorder(), context, sleep=sleep)
    assert len(waited) == waits


async def test_a_models_used_up_day_is_recorded_and_says_what_to_do() -> None:
    api, recorder = FakeApi(quota_error(PER_DAY)), Recorder()
    with pytest.raises(LLMQuotaError, match="enable billing"):
        await generate(api, recorder)
    assert [call.error for call in recorder.calls] == ["daily quota used up"]


def test_gemini_without_a_key_is_refused(make_settings: Callable[..., Settings]) -> None:
    with pytest.raises(LLMConfigError, match="GEMINI_API_KEY, LLM_MODEL_FAST"):
        build_llm(make_settings(llm_provider="gemini"), Recorder())


def test_embed_dim_must_match_the_column(make_settings: Callable[..., Settings]) -> None:
    with pytest.raises(LLMConfigError, match="code_chunks"):
        build_embeddings(make_settings(llm_provider="fake", embed_dim=1536), Recorder())

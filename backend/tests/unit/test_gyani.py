"""The requests follow the published docs (docs/VOICE_PROVIDER.md), not a live account."""

import asyncio
import json
import logging
import math
from collections.abc import Awaitable, Callable, Sequence

import httpx2
import pytest

from app.voice import gyani
from app.voice.audio import SAMPLE_RATE
from app.voice.gyani import GyaniSpeechProvider
from app.voice.provider import SpeechError

Handler = Callable[[httpx2.Request], httpx2.Response | Awaitable[httpx2.Response]]


class FakeTime:
    def __init__(self) -> None:
        self.now = 100.0
        self.waits: list[float] = []

    def clock(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.now += seconds
        if seconds:
            self.waits.append(round(seconds, 2))


class FakeApi:
    """Each key gets its listed failures, one per request, and works after that."""

    def __init__(self, **failures: list[int | httpx2.TransportError]) -> None:
        self.failures = failures
        self.used: list[str] = []

    async def __call__(self, request: httpx2.Request) -> httpx2.Response:
        key = request.headers["x-api-key-id"]
        self.used.append(key)
        await asyncio.sleep(0)  # so that concurrent calls overlap
        if not self.failures.get(key):
            return audio()
        failure = self.failures[key].pop(0)
        if isinstance(failure, int):
            return httpx2.Response(failure)
        raise failure


def provider(
    handler: Handler, time: FakeTime | None = None, keys: Sequence[str] = ("secret-key",)
) -> GyaniSpeechProvider:
    time = time or FakeTime()
    return GyaniSpeechProvider(
        keys,
        transport=httpx2.MockTransport(handler),
        sleep=time.sleep,
        clock=time.clock,
    )


def transcript(text: str) -> httpx2.Response:
    return httpx2.Response(200, json={"success": True, "transcript": text})


def audio() -> httpx2.Response:
    return httpx2.Response(200, content=b"mp3", headers={"content-type": "audio/mpeg"})


async def together(*calls: Awaitable[object]) -> None:
    """A call that waits for ever fails the test instead of blocking it."""
    async with asyncio.timeout(5):
        await asyncio.gather(*calls)


@pytest.fixture
def recording(monkeypatch: pytest.MonkeyPatch) -> Callable[[float], None]:
    """Make every upload decode to this many seconds of sound."""

    def of_length(seconds: float) -> None:
        async def decode(audio: bytes, mime: str) -> bytes:
            return bytes([1, 1]) * math.ceil(seconds * SAMPLE_RATE)

        monkeypatch.setattr(gyani, "decode", decode)

    return of_length


async def test_transcribe_request(recording: Callable[[float], None]) -> None:
    recording(3)
    requests = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        requests.append(request)
        return transcript(" hello there ")

    result = await provider(handler).transcribe(b"...", "audio/webm")
    assert (result.text, result.confidence) == ("hello there", None)
    [request] = requests
    assert str(request.url) == "https://api.vachana.ai/stt/v3"
    assert request.headers["x-api-key-id"] == "secret-key"
    body = request.read()
    assert b'name="audio_file"; filename="answer.wav"' in body
    assert b"en-IN" in body


async def test_long_answers_are_sent_in_order(recording: Callable[[float], None]) -> None:
    recording(60)
    time, texts = FakeTime(), iter(["one", "", "three"])
    result = await provider(lambda _: transcript(next(texts)), time).transcribe(b"", "audio/webm")
    assert result.text == "one three"
    assert time.waits == [1.0, 1.0]  # at most one request a second


async def test_silence_is_an_empty_transcript(recording: Callable[[float], None]) -> None:
    recording(1)
    assert (await provider(lambda _: transcript("")).transcribe(b"", "audio/webm")).text == ""


async def test_synthesize_request() -> None:
    sent = {}

    def handler(request: httpx2.Request) -> httpx2.Response:
        sent.update(json.loads(request.read()), path=request.url.path)
        return httpx2.Response(200, content=b"mp3", headers={"content-type": "audio/mpeg"})

    audio = await provider(handler).synthesize("Why a TTL?")
    assert (audio.data, audio.mime) == (b"mp3", "audio/mpeg")
    assert sent["path"] == "/api/v1/tts/inference"
    assert (sent["text"], sent["voice"], sent["model"]) == ("Why a TTL?", "Kaveri", "timbre-v2.5")


async def test_temporary_failures_are_retried() -> None:
    replies = iter(
        [
            httpx2.Response(429, json={"detail": {}}),
            httpx2.Response(503),
            httpx2.Response(200, content=b"x", headers={"content-type": "audio/mpeg"}),
        ]
    )
    time = FakeTime()
    assert (await provider(lambda _: next(replies), time).synthesize("Hi")).data == b"x"
    assert time.waits == [1.0, 2.0]


@pytest.mark.parametrize(("status", "attempts"), [(401, 1), (402, 1), (429, 4), (500, 4)])
async def test_failures_do_not_leak_the_request(status: int, attempts: int) -> None:
    calls = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        calls.append(request)
        return httpx2.Response(status, text="private words and secret-key")

    with pytest.raises(SpeechError) as error:
        await provider(handler).synthesize("private words")
    assert len(calls) == attempts
    assert "private" not in str(error.value)
    assert "secret-key" not in str(error.value)


async def test_connection_errors_become_speech_errors() -> None:
    def handler(request: httpx2.Request) -> httpx2.Response:
        raise httpx2.ConnectError("refused")

    with pytest.raises(SpeechError, match="ConnectError"):
        await provider(handler).synthesize("Hi")


def test_a_key_is_needed() -> None:
    with pytest.raises(ValueError, match="at least one API key"):
        GyaniSpeechProvider([])


@pytest.mark.parametrize("status", [401, 402, 403])
async def test_a_refused_key_is_replaced_at_once_and_skipped_for_a_while(status: int) -> None:
    api, time = FakeApi(one=[status]), FakeTime()
    speech = provider(api, time, keys=["one", "two", "three"])
    assert (await speech.synthesize("Hi")).data == b"mp3"
    assert (api.used, time.waits) == (["one", "two"], [])

    for _ in range(3):
        await speech.synthesize("Hi")
    assert api.used[2:] == ["three", "two", "three"]  # the others take turns

    time.now += gyani.REFUSED_FOR_S
    await speech.synthesize("Hi")
    assert api.used[-1] == "one"


async def test_a_temporary_failure_waits_before_the_next_key() -> None:
    api = FakeApi(one=[429], two=[401], three=[httpx2.ConnectError("refused")])
    time = FakeTime()
    speech = provider(api, time, keys=["one", "two", "three", "four"])
    assert (await speech.synthesize("Hi")).data == b"mp3"
    assert api.used == ["one", "two", "three", "four"]
    assert time.waits == [1.0, 2.0]  # none for the refused key


async def test_more_keys_do_not_mean_more_attempts() -> None:
    keys = ["one", "two", "three", "four", "five", "six", "seven"]
    api = FakeApi(**{key: [503] for key in keys})
    with pytest.raises(SpeechError, match="HTTP 503"):
        await provider(api, keys=keys).synthesize("Hi")
    assert api.used == keys[:4]


@pytest.mark.parametrize("status", [400, 422])
async def test_a_bad_request_is_not_repeated_with_other_keys(status: int) -> None:
    api = FakeApi(one=[status])
    with pytest.raises(SpeechError, match=f"HTTP {status}"):
        await provider(api, keys=["one", "two"]).synthesize("Hi")
    assert api.used == ["one"]


async def test_all_keys_refused() -> None:
    api, time = FakeApi(one=[401, 401], two=[402]), FakeTime()
    speech = provider(api, time, keys=["one", "two"])
    with pytest.raises(SpeechError, match=r"all keys were refused \(HTTP 402\)"):
        await speech.synthesize("Hi")
    assert (api.used, time.waits) == (["one", "two"], [])

    # From here a call tries one key, so that new credit is noticed
    with pytest.raises(SpeechError, match=r"all keys were refused \(HTTP 401\)"):
        await speech.synthesize("Hi")
    for _ in range(2):
        await speech.synthesize("Hi")
    assert api.used[2:] == ["one", "two", "two"]


async def test_a_key_for_one_service_stays_in_use_for_it(
    recording: Callable[[float], None],
) -> None:
    recording(1)

    def handler(request: httpx2.Request) -> httpx2.Response:
        hearing = request.url.path == gyani.STT_PATH
        if request.headers["x-api-key-id"] != ("ears" if hearing else "voice"):
            return httpx2.Response(403)
        return transcript("hello") if hearing else audio()

    speech = provider(handler, keys=["ears", "voice"])
    for _ in range(2):
        assert (await speech.synthesize("Hi")).data == b"mp3"
        assert (await speech.transcribe(b"", "audio/webm")).text == "hello"


async def test_keys_stay_out_of_logs_and_errors(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)

    def handler(request: httpx2.Request) -> httpx2.Response:
        key = request.headers["x-api-key-id"]
        if key == "secret-a":
            return httpx2.Response(402)
        # This is how httpx2 reports a key with a line break in it
        raise httpx2.LocalProtocolError(f"Illegal header value {key!r}")

    speech = provider(handler, keys=["secret-a", "secret-b"])
    with pytest.raises(SpeechError, match="LocalProtocolError") as error:
        await speech.synthesize("Hi")
    assert "refused key 1 of 2" in caplog.text
    assert "secret" not in caplog.text + str(error.value) + repr(speech._keys)
    assert error.value.__context__ is None  # a traceback would print it too


async def test_a_refused_key_costs_a_burst_of_calls_one_request() -> None:
    api = FakeApi(one=[402, 402, 402, 402])
    speech = provider(api, keys=["one", "two"])
    await together(*(speech.synthesize("Hi") for _ in range(4)))
    assert api.used.count("one") == 1


async def test_a_slow_key_holds_up_no_other_call() -> None:
    used = []
    sent, give_up = asyncio.Event(), asyncio.Event()

    async def handler(request: httpx2.Request) -> httpx2.Response:
        used.append(key := request.headers["x-api-key-id"])
        if key == "one":
            sent.set()
            await give_up.wait()
            return httpx2.Response(503)
        await asyncio.sleep(0)
        return audio()

    speech = provider(handler, keys=["one", "two"])
    slow = asyncio.create_task(speech.synthesize("Hi"))
    await sent.wait()
    await together(*(speech.synthesize("Hi") for _ in range(3)))
    give_up.set()
    await together(slow)
    # The slow call ends up with the other key as well, although that one was used last
    assert used == ["one", "two", "two", "two", "two"]


async def test_a_key_sends_one_request_at_a_time() -> None:
    running = 0

    async def handler(request: httpx2.Request) -> httpx2.Response:
        nonlocal running
        running += 1
        assert running == 1
        await asyncio.sleep(0)
        running -= 1
        return audio()

    time = FakeTime()
    speech = provider(handler, time)
    await together(*(speech.synthesize("Hi") for _ in range(3)))
    assert time.waits == [1.0, 1.0]


async def test_a_long_answer_lets_other_calls_in_between(
    recording: Callable[[float], None],
) -> None:
    recording(60)
    paths = []

    async def handler(request: httpx2.Request) -> httpx2.Response:
        paths.append(path := request.url.path)
        await asyncio.sleep(0)
        return transcript("") if path == gyani.STT_PATH else audio()

    speech = provider(handler)
    await together(speech.transcribe(b"", "audio/webm"), speech.synthesize("Hi"))
    assert paths == [gyani.STT_PATH, gyani.TTS_PATH, gyani.STT_PATH, gyani.STT_PATH]


async def test_a_cancelled_call_gives_its_key_back() -> None:
    sent = asyncio.Event()

    async def handler(request: httpx2.Request) -> httpx2.Response:
        if not sent.is_set():
            sent.set()
            await asyncio.Event().wait()
        return audio()

    speech = provider(handler)
    cancelled = asyncio.create_task(speech.synthesize("Hi"))
    await sent.wait()
    cancelled.cancel()
    await together(speech.synthesize("Hi"))

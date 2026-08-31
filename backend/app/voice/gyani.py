"""Gnani.ai (Vachana) speech API. Facts and open questions: docs/VOICE_PROVIDER.md."""

import asyncio
import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any

import httpx2

from app.voice.audio import SAMPLE_BYTES, SAMPLE_RATE, decode, split_at_pauses, to_wav
from app.voice.provider import AudioBlob, SpeechError, Transcript

logger = logging.getLogger(__name__)

BASE_URL = "https://api.vachana.ai"
STT_PATH = "/stt/v3"
TTS_PATH = "/api/v1/tts/inference"
TTS_MODEL = "timbre-v2.5"
MAX_CLIP_S = 28  # the API takes up to 30
MIN_CLIP_S = 0.1
MAX_TTS_CHARS = 2048
MIN_INTERVAL_S = 1.0  # one request per second per key
RETRY_DELAYS_S = (1.0, 2.0, 4.0)
RETRY_STATUSES = {429, 500, 503, 504}
REFUSED_STATUSES = {401, 402, 403}  # wrong key, no credit, no access to this service
REFUSED_FOR_S = 600.0  # then the key gets another chance: it may have credit again
TIMEOUT_S = 60


@dataclass(eq=False)
class _Key:
    name: str  # its position, for the log: the key itself must never get there
    headers: httpx2.Headers = field(repr=False)
    busy: bool = False  # one request at a time
    next_call_at: float = 0.0
    refused_until: dict[str, float] = field(default_factory=dict)  # by path: access is per service

    def is_refused(self, path: str, now: float) -> bool:
        return self.refused_until.get(path, 0.0) > now


class GyaniSpeechProvider:
    """Uses its API keys in turn. When one fails, the next one takes over."""

    def __init__(
        self,
        api_keys: Sequence[str],
        voice: str = "Kaveri",
        transport: httpx2.AsyncBaseTransport | None = None,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if not api_keys:
            raise ValueError("the speech provider needs at least one API key")
        # Built now, so that a key with a non-ASCII character fails at startup, not mid-interview
        self._keys = [
            _Key(f"key {position} of {len(api_keys)}", httpx2.Headers({"X-API-Key-ID": value}))
            for position, value in enumerate(api_keys, start=1)
        ]
        self._key_freed = asyncio.Event()
        self._client = httpx2.AsyncClient(base_url=BASE_URL, timeout=TIMEOUT_S, transport=transport)
        self._voice = voice
        self._sleep = sleep
        self._clock = clock

    async def transcribe(self, audio: bytes, mime: str, language: str = "en-IN") -> Transcript:
        pcm = await decode(audio, mime)
        texts = []
        for piece in split_at_pauses(pcm, MAX_CLIP_S):
            if len(piece) < MIN_CLIP_S * SAMPLE_RATE * SAMPLE_BYTES:
                continue
            response = await self._post(
                STT_PATH,
                # The API reads the format from the file extension
                files={"audio_file": ("answer.wav", to_wav(piece), "audio/wav")},
                data={"language_code": language},
            )
            texts.append(_transcript_of(response).strip())
        # The API reports no confidence, so neither do we
        return Transcript(" ".join(filter(None, texts)), None)

    async def synthesize(self, text: str, voice: str | None = None) -> AudioBlob:
        if len(text) > MAX_TTS_CHARS:
            raise SpeechError(f"text is longer than {MAX_TTS_CHARS} characters")
        response = await self._post(
            TTS_PATH,
            json={
                "text": text,
                "voice": voice or self._voice,
                "model": TTS_MODEL,
                "language": "en-IN",
                "audio_config": {"container": "mp3", "sample_rate": 24_000, "bitrate": "128k"},
            },
        )
        if not response.headers.get("content-type", "").startswith("audio/"):
            raise SpeechError("the speech service did not return audio")
        return AudioBlob(response.content, "audio/mpeg")

    async def aclose(self) -> None:
        await self._client.aclose()

    async def _post(self, path: str, **request: Any) -> httpx2.Response:
        """Temporary failures are tried again after a wait, each time with the next key."""
        tried: set[_Key] = set()
        for delay in (*RETRY_DELAYS_S, None):
            try:
                response = await self._send(path, tried, **request)
            except httpx2.TransportError as exc:
                failure = type(exc).__name__
            else:
                if response.is_success:
                    return response
                failure = f"HTTP {response.status_code}"
                if response.status_code not in RETRY_STATUSES:
                    break
            if delay is not None:
                await self._sleep(delay)
        # The body may quote the request, so only the status is kept
        raise SpeechError(f"{path} failed: {failure}")

    async def _send(self, path: str, tried: set[_Key], **request: Any) -> httpx2.Response:
        """One request. If its key is refused, the next key is used at once."""
        while True:
            async with self._next_key(path, tried) as key:
                response = await self._client.post(path, headers=key.headers, **request)
                if response.status_code not in REFUSED_STATUSES:
                    key.refused_until.pop(path, None)
                    return response
                key.refused_until[path] = self._clock() + REFUSED_FOR_S
            failure = f"HTTP {response.status_code}"
            logger.warning("speech API refused %s for %s: %s", key.name, path, failure)
            if all(other.is_refused(path, self._clock()) for other in self._keys):
                raise SpeechError(f"{path} failed: all keys were refused ({failure})")

    @asynccontextmanager
    async def _next_key(self, path: str, tried: set[_Key]) -> AsyncIterator[_Key]:
        """Hold the best key for one request, and at most one a second."""

        def preference(key: _Key) -> tuple[bool, bool, bool, float]:
            return (
                key.is_refused(path, self._clock()),  # only when no other key is left
                key in tried,  # a retry goes to a key this call has not used yet
                key.busy,
                key.next_call_at,  # the one unused for longest, so that they take turns
            )

        # The event keeps no order, so this lets calls that are already waiting go first
        await asyncio.sleep(0)
        while (key := min(self._keys, key=preference)).busy:
            self._key_freed.clear()
            await self._key_freed.wait()
        key.busy = True
        tried.add(key)
        try:
            await self._sleep(max(0.0, key.next_call_at - self._clock()))
            key.next_call_at = self._clock() + MIN_INTERVAL_S
            yield key
        finally:
            key.busy = False
            self._key_freed.set()


def _transcript_of(response: httpx2.Response) -> str:
    try:
        body = response.json()
    except ValueError as exc:
        raise SpeechError("the speech service returned something unreadable") from exc
    if not isinstance(body, dict) or not body.get("success"):
        raise SpeechError("the speech service could not transcribe the recording")
    return str(body.get("transcript") or "")

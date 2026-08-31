"""Gnani.ai for real. Needs VOICE_PROVIDER_API_KEY in the repo-root .env, and ffmpeg."""

import io
import re
import wave
from collections.abc import AsyncIterator

import pytest

from app.core.config import Settings
from app.voice.audio import SAMPLE_RATE, decode, to_wav
from app.voice.factory import gyani_keys
from app.voice.gyani import GyaniSpeechProvider
from app.voice.provider import SpeechError

pytestmark = pytest.mark.live

SENTENCE = "The worker retries the job three times before it gives up."


def configured_keys(settings: Settings) -> list[str]:
    """Not a fixture: pytest prints the arguments of a failing test, and keys must stay secret."""
    keys = gyani_keys(settings)
    if not keys:
        pytest.skip("VOICE_PROVIDER_API_KEY is not set")
    return keys


@pytest.fixture
async def gyani(env_settings: Settings) -> AsyncIterator[GyaniSpeechProvider]:
    provider = GyaniSpeechProvider(configured_keys(env_settings), env_settings.voice_name)
    yield provider
    await provider.aclose()


def words(text: str) -> set[str]:
    return set(re.findall(r"[a-z]+", text.lower()))


async def test_synthesise_then_transcribe_a_wav(gyani: GyaniSpeechProvider) -> None:
    spoken = await gyani.synthesize(SENTENCE)
    wav = to_wav(await decode(spoken.data, spoken.mime))
    with wave.open(io.BytesIO(wav)) as clip:
        assert clip.getnframes() / SAMPLE_RATE > 1

    heard = await gyani.transcribe(wav, "audio/wav")
    print(f"heard: {heard.text!r}")
    assert len(words(heard.text) & words(SENTENCE)) >= len(words(SENTENCE)) // 2
    assert heard.confidence is None  # the API reports none; see docs/VOICE_PROVIDER.md


async def test_silence_is_an_empty_transcript(gyani: GyaniSpeechProvider) -> None:
    heard = await gyani.transcribe(to_wav(bytes(SAMPLE_RATE * 2)), "audio/wav")
    assert heard.text == ""


async def test_which_keys_work(env_settings: Settings, capsys: pytest.CaptureFixture[str]) -> None:
    """Reports each key by its position. One that works is enough, since they are backups."""
    results = []
    for key in configured_keys(env_settings):
        provider = GyaniSpeechProvider([key], env_settings.voice_name)
        try:
            await provider.synthesize("Hi.")
            results.append("works")
        except SpeechError as exc:
            results.append(str(exc).replace("all keys were refused", "refused"))
        finally:
            await provider.aclose()
    with capsys.disabled():
        print()
        for position, result in enumerate(results, start=1):
            print(f"key {position} of {len(results)}: {result}")
    assert "works" in results


async def test_a_wrong_key_hands_over_to_the_next(
    env_settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    keys = ["not-a-key", *configured_keys(env_settings)]
    provider = GyaniSpeechProvider(keys, env_settings.voice_name)
    assert (await provider.synthesize("Hi.")).data
    await provider.aclose()
    assert "refused key 1 of" in caplog.text

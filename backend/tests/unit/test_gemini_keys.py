"""Several Gemini keys used in turn, with the next key taking over when one is used up."""

from typing import Any

import pytest
from google.genai import errors

from app.llm.gemini import KeyRing, split_keys


def quota(code: int = 429) -> errors.APIError:
    body = {"error": {"code": code, "status": "RESOURCE_EXHAUSTED", "message": "used up"}}
    return errors.APIError(code, body)


class FakeModels:
    def __init__(self, name: str, *answers: Any) -> None:
        self.name = name
        self.answers = list(answers)
        self.calls = 0

    async def generate_content(self, **kwargs: Any) -> str:
        return await self._answer()

    async def embed_content(self, **kwargs: Any) -> str:
        return await self._answer()

    async def _answer(self) -> str:
        self.calls += 1
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return f"{self.name}:{answer}"


class FakeClient:
    def __init__(self, models: FakeModels) -> None:
        self.aio = type("Aio", (), {"models": models})()


def ring(*models: FakeModels) -> KeyRing:
    return KeyRing([FakeClient(m) for m in models])  # type: ignore[list-item]


async def test_calls_take_turns_between_the_keys() -> None:
    a, b = FakeModels("a", 1, 2), FakeModels("b", 3)
    keys = ring(a, b)
    assert await keys.aio.models.generate_content(model="m") == "a:1"
    assert await keys.aio.models.generate_content(model="m") == "b:3"
    assert await keys.aio.models.generate_content(model="m") == "a:2"


async def test_a_key_used_up_hands_the_call_to_the_next_key() -> None:
    a, b = FakeModels("a", quota()), FakeModels("b", 7)
    assert await ring(a, b).aio.models.generate_content(model="m") == "b:7"
    assert a.calls == 1 and b.calls == 1


async def test_embeddings_fail_over_the_same_way() -> None:
    a, b = FakeModels("a", quota()), FakeModels("b", 9)
    assert await ring(a, b).aio.models.embed_content(model="e") == "b:9"


async def test_when_every_key_is_used_up_the_last_error_is_raised() -> None:
    keys = ring(FakeModels("a", quota()), FakeModels("b", quota()))
    with pytest.raises(errors.APIError):
        await keys.aio.models.generate_content(model="m")


async def test_other_errors_are_not_passed_on() -> None:
    a, b = FakeModels("a", quota(400)), FakeModels("b", 1)
    with pytest.raises(errors.APIError):
        await ring(a, b).aio.models.generate_content(model="m")
    assert b.calls == 0


def test_a_ring_needs_a_key() -> None:
    with pytest.raises(ValueError):
        KeyRing([])


@pytest.mark.parametrize(
    ("text", "keys"),
    [("one", ["one"]), (" a , b,a ,, c ", ["a", "b", "c"]), ("", [])],
)
def test_keys_are_split_on_commas(text: str, keys: list[str]) -> None:
    assert split_keys(text) == keys

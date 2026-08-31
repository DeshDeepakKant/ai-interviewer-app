import pytest
from pydantic import BaseModel

from app.llm.fallback import FallbackProvider
from app.llm.provider import LLMOutputError, LLMQuotaError, LLMResult
from app.llm.structured import RequestFailed


class Answer(BaseModel):
    text: str


class Stub:
    """Raises `error` if given one, and otherwise answers with its name."""

    def __init__(self, name: str, error: Exception | None = None) -> None:
        self.name, self.error, self.calls = name, error, 0

    async def generate_json(self, **kwargs: object) -> LLMResult[Answer]:
        self.calls += 1
        if self.error:
            raise self.error
        return LLMResult(Answer(text=self.name), "p", 1, self.name, 1, 1)


async def ask(*providers: Stub) -> str:
    result = await FallbackProvider(providers).generate_json(
        prompt_id="p", system="s", user="u", schema=Answer, model_tier="fast"
    )
    return result.model


async def test_the_backup_is_left_alone_while_the_first_answers() -> None:
    first, backup = Stub("first"), Stub("backup")
    assert await ask(first, backup) == "first"
    assert backup.calls == 0


@pytest.mark.parametrize("error", [LLMQuotaError("used up"), RequestFailed("HTTP 503")])
async def test_the_backup_answers_when_the_first_cannot(error: Exception) -> None:
    assert await ask(Stub("first", error), Stub("backup")) == "backup"


async def test_the_failure_of_the_last_one_is_reported() -> None:
    with pytest.raises(LLMQuotaError, match="second"):
        await ask(Stub("a", RequestFailed("first")), Stub("b", LLMQuotaError("second")))


async def test_a_reply_that_does_not_fit_fails_the_step() -> None:
    backup = Stub("backup")
    with pytest.raises(LLMOutputError):
        await ask(Stub("first", LLMOutputError("not the schema")), backup)
    assert backup.calls == 0

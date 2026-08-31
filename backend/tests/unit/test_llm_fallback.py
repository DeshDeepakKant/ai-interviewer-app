import asyncio

import pytest
from pydantic import BaseModel

from app.llm.fallback import FallbackProvider
from app.llm.provider import CallRecord, LLMOutputError, LLMQuotaError, LLMResult
from app.llm.structured import Reply, RequestFailed, checked_json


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


class Slow(Stub):
    """Answers, but not soon."""

    async def generate_json(self, **kwargs: object) -> LLMResult[Answer]:
        self.calls += 1
        await asyncio.sleep(0.2)
        return LLMResult(Answer(text=self.name), "p", 1, self.name, 1, 1)


async def ask_for(prompt_id: str, *providers: Stub, limit: float | None = 0.02) -> str:
    result = await FallbackProvider(providers, interactive_timeout_s=limit).generate_json(
        prompt_id=prompt_id, system="s", user="u", schema=Answer, model_tier="strong"
    )
    return result.model


@pytest.mark.parametrize("prompt_id", ["question_gen", "followup_decide"])
async def test_a_waiting_candidate_gets_the_backup_when_the_first_is_slow(prompt_id: str) -> None:
    assert await ask_for(prompt_id, Slow("first"), Stub("backup")) == "backup"


@pytest.mark.parametrize("prompt_id", ["rubric_score", "repo_summarize", "resume_parse"])
async def test_work_nobody_waits_for_is_given_its_time(prompt_id: str) -> None:
    backup = Stub("backup")
    assert await ask_for(prompt_id, Slow("first"), backup) == "first"
    assert backup.calls == 0


async def test_the_last_one_is_given_its_time() -> None:
    """There is nobody else to ask, so a late answer is better than none."""
    assert await ask_for("question_gen", Slow("first"), Slow("backup")) == "backup"
    assert await ask_for("question_gen", Slow("only")) == "only"
    assert await ask_for("question_gen", Slow("first"), Stub("backup"), limit=None) == "first"


async def test_a_slow_one_is_not_waited_for_again_and_again() -> None:
    slow, backup = Slow("first"), Stub("backup")
    provider = FallbackProvider([slow, backup], interactive_timeout_s=0.02)

    async def model_for(prompt_id: str) -> str:
        result = await provider.generate_json(
            prompt_id=prompt_id, system="s", user="u", schema=Answer, model_tier="strong"
        )
        return result.model

    assert [await model_for("question_gen") for _ in range(3)] == ["backup"] * 3
    assert slow.calls == 1
    assert await model_for("rubric_score") == "first"  # nobody waits for this one


async def test_a_slow_one_is_asked_again_after_the_pause() -> None:
    slow = Slow("first")
    provider = FallbackProvider(
        [slow, Stub("backup")], interactive_timeout_s=0.02, slow_pause_s=0.01
    )
    for _ in range(2):
        await provider.generate_json(
            prompt_id="question_gen", system="s", user="u", schema=Answer, model_tier="strong"
        )
        await asyncio.sleep(0.02)
    assert slow.calls == 2


async def test_a_strong_model_that_failed_is_left_alone_for_a_while() -> None:
    down, backup = Stub("first", RequestFailed("HTTP 503")), Stub("backup")
    provider = FallbackProvider([down, backup])
    for tier in ("strong", "strong", "fast", "fast"):
        await provider.generate_json(
            prompt_id="p", system="s", user="u", schema=Answer, model_tier=tier
        )
    # The fast one is asked every time: an analysis would soon use up the backup's quota
    assert (down.calls, backup.calls) == (3, 4)


class Busy(Stub):
    """Only its fast model answers in time."""

    async def generate_json(self, *, model_tier: str, **kwargs: object) -> LLMResult[Answer]:
        self.calls += 1
        if model_tier == "strong":
            await asyncio.sleep(0.2)
        name = f"{self.name}, {model_tier}"
        return LLMResult(Answer(text=name), "p", 1, name, 1, 1)


async def test_the_fast_models_answer_when_every_strong_one_is_slow() -> None:
    assert await ask_for("question_gen", Busy("first"), Busy("backup")) == "first, fast"
    # Work that nobody waits for never gets a weaker model
    assert await ask_for("rubric_score", Busy("first"), Busy("backup")) == "first, strong"


async def test_a_score_moves_on_after_its_own_limit_and_never_gets_a_fast_model() -> None:
    first, backup = Busy("first"), Stub("backup")
    provider = FallbackProvider([first, backup], interactive_timeout_s=0.01, scoring_timeout_s=0.05)
    for _ in range(2):
        result = await provider.generate_json(
            prompt_id="rubric_score", system="s", user="u", schema=Answer, model_tier="strong"
        )
        assert result.model == "backup"
    assert first.calls == 1  # the second attempt does not wait again


async def test_a_timeout_that_is_not_ours_is_not_hidden() -> None:
    backup = Stub("backup")
    with pytest.raises(TimeoutError):
        await ask_for("question_gen", Stub("first", TimeoutError()), backup, limit=5)
    assert backup.calls == 0


async def test_an_abandoned_request_is_recorded_like_a_failed_one() -> None:
    records: list[CallRecord] = []

    class Recorder:
        async def record(self, call: CallRecord) -> None:
            records.append(call)

    class Hanging(Stub):
        async def generate_json(self, **kwargs: object) -> LLMResult[Answer]:
            async def send(text: str) -> Reply:
                await asyncio.sleep(60)
                raise AssertionError("unreachable")

            return await checked_json(
                send,
                prompt_id="question_gen",
                model="slow-model",
                user="u",
                schema=Answer,
                prices={},
                recorder=Recorder(),
                context=None,
            )

    assert await ask_for("question_gen", Hanging("first"), Stub("backup")) == "backup"
    [call] = records
    assert (call.model, call.ok, call.error) == (
        "slow-model",
        False,
        "given up before a reply came",
    )

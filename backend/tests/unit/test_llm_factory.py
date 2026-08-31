from collections.abc import Callable
from typing import Any

import pytest

from app.core.config import Settings
from app.llm.deepseek import DeepSeekProvider
from app.llm.factory import build_embeddings, build_llm
from app.llm.fake import FakeEmbeddingProvider, FakeLLMProvider
from app.llm.gemini import GeminiEmbeddingProvider, GeminiProvider
from app.llm.provider import CallRecord, LLMConfigError

FREE = {"input": 0, "output": 0}
KEYS = {
    "gemini_api_key": "a-key",
    "deepseek_api_key": "a-key",
    "llm_model_fast": "a-model",
    "llm_model_strong": "another-model",
    "embed_model": "an-embedder",
    "llm_prices": {"a-model": FREE, "another-model": FREE, "an-embedder": FREE},
}


class Recorder:
    async def record(self, call: CallRecord) -> None: ...


@pytest.mark.parametrize(
    ("name", "url", "key_name"),
    [
        ("groq", "https://api.groq.com/openai/v1", "groq_api_key"),
        ("openrouter", "https://openrouter.ai/api/v1", "openrouter_api_key"),
    ],
)
def test_groq_and_openrouter_send_their_key_to_their_own_address(
    make_settings: Callable[..., Settings], name: str, url: str, key_name: str
) -> None:
    settings = make_settings(llm_provider=name, **KEYS, **{key_name: "their-key"})
    llm = build_llm(settings, Recorder())
    assert isinstance(llm, DeepSeekProvider)
    assert str(llm._client.base_url).rstrip("/") == url
    assert llm._client.headers["authorization"] == "Bearer their-key"
    assert llm._service.lower() == name  # error messages name the right service
    assert (llm._model_fields is not None) == (name == "groq")


@pytest.mark.parametrize(
    ("name", "key_name"), [("groq", "groq_api_key"), ("openrouter", "openrouter_api_key")]
)
def test_groq_and_openrouter_need_their_key(
    make_settings: Callable[..., Settings], name: str, key_name: str
) -> None:
    with pytest.raises(LLMConfigError, match=key_name.split("_")[0].upper()):
        build_llm(make_settings(llm_provider=name, **KEYS), Recorder())


@pytest.mark.parametrize(
    ("name", "chat", "embeddings"),
    [
        ("gemini", GeminiProvider, GeminiEmbeddingProvider),
        ("deepseek", DeepSeekProvider, GeminiEmbeddingProvider),  # it has no embedding model
        ("groq", DeepSeekProvider, GeminiEmbeddingProvider),
        ("openrouter", DeepSeekProvider, GeminiEmbeddingProvider),
        ("fake", FakeLLMProvider, FakeEmbeddingProvider),
    ],
)
def test_llm_provider_selects_the_models(
    make_settings: Callable[..., Settings], name: str, chat: type, embeddings: type
) -> None:
    keys = {"groq_api_key": "a-key", "openrouter_api_key": "a-key"}
    settings = make_settings(llm_provider=name, **KEYS, **keys)
    assert isinstance(build_llm(settings, Recorder()), chat)
    assert isinstance(build_embeddings(settings, Recorder()), embeddings)


@pytest.mark.parametrize(
    ("build", "missing", "message"),
    [
        (
            lambda settings: build_llm(settings, Recorder()),
            "deepseek_api_key",
            "DEEPSEEK_API_KEY must be set for LLM_PROVIDER=deepseek",
        ),
        (
            lambda settings: build_embeddings(settings, Recorder()),
            "gemini_api_key",
            "GEMINI_API_KEY must be set for embeddings, which always come from Gemini",
        ),
    ],
)
def test_deepseek_needs_both_keys(
    make_settings: Callable[..., Settings],
    build: Callable[[Settings], Any],
    missing: str,
    message: str,
) -> None:
    settings = make_settings(llm_provider="deepseek", **KEYS | {missing: ""})
    with pytest.raises(LLMConfigError, match=message):
        build(settings)


@pytest.mark.parametrize("provider", ["gemini", "deepseek"])
@pytest.mark.parametrize("unpriced", ["a-model", "another-model", "an-embedder"])
def test_a_model_without_a_price_is_refused(
    make_settings: Callable[..., Settings], provider: str, unpriced: str
) -> None:
    """The daily budget adds up costs, and would not notice a call that has none."""
    prices = {model: FREE for model in ("a-model", "another-model", "an-embedder")}
    del prices[unpriced]
    settings = make_settings(llm_provider=provider, **KEYS | {"llm_prices": prices})
    with pytest.raises(LLMConfigError, match=f"LLM_PRICES has no price for {unpriced}"):
        build_llm(settings, Recorder())
        build_embeddings(settings, Recorder())


def test_the_fake_provider_needs_no_prices(make_settings: Callable[..., Settings]) -> None:
    settings = make_settings(llm_provider="fake", llm_prices={})
    build_llm(settings, Recorder())
    build_embeddings(settings, Recorder())

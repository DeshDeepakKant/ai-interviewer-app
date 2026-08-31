from app.core.config import EMBED_DIM, Settings
from app.llm.deepseek import DeepSeekProvider, create_deepseek_client
from app.llm.demo import DEMO_REPLIES
from app.llm.fake import FakeEmbeddingProvider, FakeLLMProvider
from app.llm.gemini import (
    GeminiEmbeddingProvider,
    GeminiProvider,
    create_client,
    create_embedding_client,
)
from app.llm.provider import CallRecorder, EmbeddingProvider, LLMConfigError, LLMProvider


def _require(settings: Settings, purpose: str, *names: str) -> None:
    missing = [name.upper() for name in names if not getattr(settings, name)]
    if missing:
        raise LLMConfigError(f"{', '.join(missing)} must be set for {purpose}")


def _require_prices(settings: Settings, *models: str) -> None:
    unpriced = [model for model in dict.fromkeys(models) if model not in settings.llm_prices]
    if unpriced:
        raise LLMConfigError(
            f"LLM_PRICES has no price for {', '.join(unpriced)}, "
            "so the daily budget could not count what it costs"
        )


def build_llm(settings: Settings, recorder: CallRecorder) -> LLMProvider:
    if settings.llm_provider == "fake":
        return FakeLLMProvider(DEMO_REPLIES, recorder)
    if settings.llm_provider == "deepseek":
        _require(
            settings,
            "LLM_PROVIDER=deepseek",
            "deepseek_api_key",
            "llm_model_fast",
            "llm_model_strong",
        )
        _require_prices(settings, settings.llm_model_fast, settings.llm_model_strong)
        return DeepSeekProvider(
            create_deepseek_client(settings.deepseek_api_key.get_secret_value()),
            {"fast": settings.llm_model_fast, "strong": settings.llm_model_strong},
            settings.llm_prices,
            recorder,
            settings.llm_thinking_level,
        )
    _require(
        settings, "LLM_PROVIDER=gemini", "gemini_api_key", "llm_model_fast", "llm_model_strong"
    )
    _require_prices(settings, settings.llm_model_fast, settings.llm_model_strong)
    return GeminiProvider(
        create_client(settings.gemini_api_key.get_secret_value()),
        {"fast": settings.llm_model_fast, "strong": settings.llm_model_strong},
        settings.llm_prices,
        recorder,
        settings.llm_thinking_level,
    )


def build_embeddings(settings: Settings, recorder: CallRecorder) -> EmbeddingProvider:
    if settings.embed_dim != EMBED_DIM:
        raise LLMConfigError(
            f"EMBED_DIM={settings.embed_dim} but code_chunks.embedding holds {EMBED_DIM} values"
        )
    if settings.llm_provider == "fake":
        return FakeEmbeddingProvider(settings.embed_dim)
    _require(settings, "embeddings, which always come from Gemini", "gemini_api_key", "embed_model")
    _require_prices(settings, settings.embed_model)
    return GeminiEmbeddingProvider(
        create_embedding_client(settings.gemini_api_key.get_secret_value()),
        settings.embed_model,
        settings.embed_dim,
        settings.llm_prices,
        recorder,
    )

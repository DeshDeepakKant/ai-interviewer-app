from app.core.config import EMBED_DIM, Settings
from app.llm.deepseek import (
    GROQ_BASE_URL,
    OPENROUTER_BASE_URL,
    DeepSeekProvider,
    create_deepseek_client,
    groq_fields,
)
from app.llm.demo import DEMO_REPLIES
from app.llm.fake import FakeEmbeddingProvider, FakeLLMProvider
from app.llm.fallback import FallbackProvider
from app.llm.gemini import (
    QUOTA_WAITS,
    REQUEST_TIMEOUT_MS,
    GeminiClient,
    GeminiEmbeddingProvider,
    GeminiProvider,
    KeyRing,
    create_client,
    split_keys,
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


# With a backup to turn to, a slow or failing request is given up on sooner: an interview step is
# cut off after 290 s
BACKED_ATTEMPTS = 2
BACKED_TIMEOUT_MS = 60_000


def _gemini(
    settings: Settings, attempts: int = 5, timeout_ms: int = REQUEST_TIMEOUT_MS
) -> GeminiClient:
    """Every key in GEMINI_API_KEY, used in turn so that one key's free quota is not the limit."""
    keys = split_keys(settings.gemini_api_key.get_secret_value())
    if not keys:
        raise LLMConfigError("GEMINI_API_KEY must hold at least one key")
    return KeyRing([create_client(key, attempts=attempts, timeout_ms=timeout_ms) for key in keys])


def build_llm(settings: Settings, recorder: CallRecorder) -> LLMProvider:
    """LLM_PROVIDER, backed up by those in LLM_BACKUPS."""
    if settings.llm_provider == "fake" or not settings.llm_backups:
        return _build_one(settings, recorder)
    backups = [
        settings.model_copy(
            update={
                "llm_provider": name,
                "llm_model_fast": models.fast,
                "llm_model_strong": models.strong,
            }
        )
        for name, models in settings.llm_backups.items()
        if name != settings.llm_provider
    ]
    return FallbackProvider(
        [_build_one(settings, recorder, backed=bool(backups))]
        + [_build_one(each, recorder) for each in backups],
        interactive_timeout_s=settings.llm_interactive_timeout_s,
        scoring_timeout_s=settings.llm_scoring_timeout_s,
    )


def _build_one(settings: Settings, recorder: CallRecorder, backed: bool = False) -> LLMProvider:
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
    if settings.llm_provider in ("groq", "openrouter"):
        return _openai_style(settings, recorder)
    _require(
        settings, "LLM_PROVIDER=gemini", "gemini_api_key", "llm_model_fast", "llm_model_strong"
    )
    _require_prices(settings, settings.llm_model_fast, settings.llm_model_strong)
    return GeminiProvider(
        _gemini(settings, BACKED_ATTEMPTS, BACKED_TIMEOUT_MS) if backed else _gemini(settings),
        {"fast": settings.llm_model_fast, "strong": settings.llm_model_strong},
        settings.llm_prices,
        recorder,
        settings.llm_thinking_level,
        # Waiting for Gemini's quota is pointless when another service can answer now
        quota_waits=0 if backed else QUOTA_WAITS,
    )


def _openai_style(settings: Settings, recorder: CallRecorder) -> LLMProvider:
    """Groq and OpenRouter take the same requests as DeepSeek, without its thinking fields."""
    groq = settings.llm_provider == "groq"
    key, url = (
        (settings.groq_api_key, GROQ_BASE_URL)
        if groq
        else (settings.openrouter_api_key, OPENROUTER_BASE_URL)
    )
    name = "LLM_PROVIDER=groq" if groq else "LLM_PROVIDER=openrouter"
    _require(settings, name, "llm_model_fast", "llm_model_strong")
    if not key.get_secret_value():
        raise LLMConfigError(f"{'GROQ' if groq else 'OPENROUTER'}_API_KEY must be set for {name}")
    _require_prices(settings, settings.llm_model_fast, settings.llm_model_strong)
    return DeepSeekProvider(
        create_deepseek_client(key.get_secret_value(), base_url=url),
        {"fast": settings.llm_model_fast, "strong": settings.llm_model_strong},
        settings.llm_prices,
        recorder,
        thinking_level=None,
        service="Groq" if groq else "OpenRouter",
        model_fields=(lambda model: groq_fields(model, settings.llm_thinking_level))
        if groq
        else None,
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
        _gemini(settings),
        settings.embed_model,
        settings.embed_dim,
        settings.llm_prices,
        recorder,
    )

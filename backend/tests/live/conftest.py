"""Real API calls, using the keys in the repo-root .env. Run with `make test-live`."""

import os

import pytest

from app.core.config import Settings
from app.llm.provider import CallRecord


class PrintRecorder:
    async def record(self, call: CallRecord) -> None:
        print(
            f"{call.prompt_id} {call.model} ${call.cost_usd} {call.latency_ms} ms "
            f"ok={call.ok} {call.error or ''}"
        )


@pytest.fixture
def recorder() -> PrintRecorder:
    return PrintRecorder()


@pytest.fixture
def env_settings() -> Settings:
    """Whatever the repo-root .env says, with placeholders for what live tests don't use."""
    os.environ.setdefault("DATABASE_URL", "postgresql://unused")
    os.environ.setdefault("REDIS_URL", "unused")
    os.environ.setdefault("JWT_SECRET", "unused-in-live-tests-but-must-be-long")
    os.environ.setdefault("DATA_ENCRYPTION_KEY", "unused-in-live-tests-but-must-be-long")
    return Settings()


@pytest.fixture
def chat_settings(env_settings: Settings) -> Settings:
    """For the chat models, from whichever real provider .env selects."""
    keys = {
        "gemini": env_settings.gemini_api_key,
        "deepseek": env_settings.deepseek_api_key,
        "groq": env_settings.groq_api_key,
        "openrouter": env_settings.openrouter_api_key,
    }
    provider = env_settings.llm_provider
    if provider not in keys:
        pytest.skip(f"LLM_PROVIDER={provider} has no real model")
    if not keys[provider].get_secret_value():
        pytest.skip(f"{provider.upper()}_API_KEY is not set")
    return env_settings


@pytest.fixture
def embedding_settings(env_settings: Settings) -> Settings:
    """For embeddings, which come from Gemini whatever LLM_PROVIDER says."""
    if not env_settings.gemini_api_key.get_secret_value():
        pytest.skip("GEMINI_API_KEY is not set")
    return env_settings.model_copy(update={"llm_provider": "gemini"})

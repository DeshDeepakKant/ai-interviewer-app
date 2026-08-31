from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import make_url

REPO_ROOT = Path(__file__).resolve().parents[3]
# Size of the code_chunks.embedding column. Changing it needs a migration and a re-analysis.
EMBED_DIM = 768


class ModelPrice(BaseModel):
    """USD per million tokens, paid tier. Output includes thinking tokens."""

    input: Decimal
    output: Decimal


class BackupModels(BaseModel):
    fast: str
    strong: str


def _default_prices() -> dict[str, ModelPrice]:
    # https://ai.google.dev/gemini-api/docs/pricing
    table = {
        "gemini-3.5-flash-lite": ("0.30", "2.50"),
        "gemini-3.6-flash": ("1.50", "7.50"),  # half of that until 2026-12-31
        "gemini-3.8-flash": ("1.50", "7.50"),  # half of that until 2026-12-31
        "gemini-helium": ("1.50", "7.50"),
        "gemini-4-carbon": ("4.00", "20.00"),
        "gemini-embedding-2": ("0.20", "0"),  # text
        # https://api-docs.deepseek.com/quick_start/pricing (peak, cache-miss)
        "deepseek-flash": ("0.30", "1.20"),
        "deepseek-v4-pro": ("1.32", "3.96"),
        # https://groq.com/pricing (check it: the free tier has its own limits)
        "openai/gpt-oss-20b": ("0.075", "0.30"),
        "openai/gpt-oss-120b": ("0.15", "0.75"),
        # OpenRouter's ":free" models cost nothing: https://openrouter.ai/models?max_price=0
        "prime-intellect/intellect-4:free": ("0", "0"),
    }
    return {
        model: ModelPrice(input=Decimal(i), output=Decimal(o)) for model, (i, o) in table.items()
    }


def asyncpg_url(url: str) -> str:
    """Hosts write their connection strings for libpq. This is the same one for SQLAlchemy.

    It needs the driver in the scheme. asyncpg says `ssl` for `sslmode`, and rejects
    `channel_binding`, which it does not support.
    """
    parsed = make_url(url)
    if parsed.drivername in ("postgres", "postgresql"):
        parsed = parsed.set(drivername="postgresql+asyncpg")
    query = dict(parsed.query)
    query.pop("channel_binding", None)
    mode = query.pop("sslmode", None) or query.pop("ssl", None)
    if mode:
        query["ssl"] = "require" if mode == "true" else mode  # libpq accepts ssl=true as well
    return parsed.set(query=query).render_as_string(hide_password=False)


class Settings(BaseSettings):
    """Runtime configuration. Environment variables win over the repo-root .env file."""

    # env_ignore_empty: a blank line copied from .env.example means "use the default"
    # hide_input_in_errors: the values are secrets, and errors end up in the host's logs
    model_config = SettingsConfigDict(
        env_file=REPO_ROOT / ".env",
        extra="ignore",
        env_ignore_empty=True,
        hide_input_in_errors=True,
    )

    # Any form a database host hands out. The value read back is always the one for asyncpg.
    database_url: str
    redis_url: str

    jwt_secret: SecretStr = Field(min_length=32)
    access_token_ttl: timedelta = timedelta(minutes=15)
    refresh_token_ttl: timedelta = timedelta(days=7)
    # Encrypts resume text. Changing it makes stored resumes unreadable.
    data_encryption_key: SecretStr = Field(min_length=32)
    resume_retention: timedelta = timedelta(days=90)

    # Hard stop for one interview, thinking tokens included
    interview_token_budget: int = 250_000

    # "fake" runs the whole app offline with canned, deterministic output
    llm_provider: Literal["gemini", "deepseek", "groq", "openrouter", "fake"] = "gemini"
    # Also needed with DeepSeek, which has no embedding model. Several keys, comma-separated,
    # are used in turn: a key whose free quota is used up hands its calls to the next one.
    gemini_api_key: SecretStr = SecretStr("")
    deepseek_api_key: SecretStr = SecretStr("")
    groq_api_key: SecretStr = SecretStr("")
    openrouter_api_key: SecretStr = SecretStr("")
    llm_model_fast: str = ""
    llm_model_strong: str = ""
    # Asked in this order when LLM_PROVIDER cannot answer (quota used up, or no reply), each with
    # its own models: {"groq": {"fast": "…", "strong": "…"}}. Embeddings have no backup.
    llm_backups: dict[Literal["gemini", "deepseek", "groq", "openrouter"], BackupModels] = Field(
        default_factory=dict
    )
    # With a backup, a question or follow-up that takes longer than this is asked of the next one
    # instead, and so are those of the next minutes: somebody is waiting for them. Analysis is
    # not held to it.
    llm_interactive_timeout_s: float = Field(default=8, gt=0)
    llm_scoring_timeout_s: float = Field(default=45, gt=0)  # the candidate waits for the report
    llm_thinking_level: Literal["minimal", "low", "medium", "high", "xhigh"] | None = None
    llm_prices: dict[str, ModelPrice] = Field(default_factory=_default_prices)
    # Model calls stop once those of the last 24 hours have cost this much, whoever made them
    llm_daily_budget_usd: Decimal = Field(default=Decimal(5), ge=0)
    embed_model: str = ""
    embed_dim: int = EMBED_DIM

    # "fake" hears a fixed sentence and speaks silence; "off" hides voice in the UI
    voice_provider: Literal["gyani", "fake", "off"] = "off"
    # One key, or several separated by commas: they are used in turn and back each other up
    voice_provider_api_key: SecretStr = SecretStr("")
    voice_name: str = "Kaveri"

    # The header in which the proxy in front puts the client's address. Rate limits count by it, so
    # it must be one that the proxy always overwrites. Unset: the address of the connection.
    client_ip_header: str | None = None

    # The built web client, served at / when set (deploy/Dockerfile sets it). Unset in development.
    web_dist: Path | None = None
    # Run the background worker inside the API process, for a host with room for one container.
    # Off: start it separately, with `arq app.workers.settings.WorkerSettings`.
    worker_in_api: bool = False

    @field_validator("database_url")
    @classmethod
    def _use_asyncpg(cls, url: str) -> str:
        return asyncpg_url(url)

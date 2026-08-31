from fastapi import APIRouter

from app.api.deps import SettingsDep
from app.api.schemas import ConfigOut
from app.core.config import Settings

MODEL_HOSTS = {
    "fake": [],
    "gemini": ["Google"],
    "deepseek": ["DeepSeek (China)", "Google"],  # Google makes the embeddings
    "groq": ["Groq", "Google"],
    "openrouter": ["OpenRouter, and the company that makes the chosen model", "Google"],
}
VOICE_HOSTS = {"off": [], "fake": [], "gyani": ["Gnani.ai"]}

router = APIRouter(tags=["config"])


def _hosts(settings: Settings) -> list[str]:
    """Every outside service that may get the data, backups included, the first one first."""
    models = [settings.llm_provider]
    if settings.llm_provider != "fake":
        models += settings.llm_backups
    hosts = [host for name in models for host in MODEL_HOSTS[name]]
    return list(dict.fromkeys(hosts + VOICE_HOSTS[settings.voice_provider]))


@router.get("/config")
async def get_config(settings: SettingsDep) -> ConfigOut:
    """What the UI needs to know before anyone signs in."""
    return ConfigOut(
        demo_mode=settings.llm_provider == "fake",
        voice_enabled=settings.voice_provider != "off",
        data_sent_to=_hosts(settings),
    )

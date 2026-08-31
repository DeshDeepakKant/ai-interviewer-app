from fastapi import APIRouter

from app.api.deps import SettingsDep
from app.api.schemas import ConfigOut

MODEL_HOSTS = {
    "fake": [],
    "gemini": ["Google"],
    "deepseek": ["DeepSeek (China)", "Google"],  # Google makes the embeddings
    "groq": ["Groq", "Google"],
    "openrouter": ["OpenRouter, and the company that makes the chosen model", "Google"],
}
VOICE_HOSTS = {"off": [], "fake": [], "gyani": ["Gnani.ai"]}

router = APIRouter(tags=["config"])


@router.get("/config")
async def get_config(settings: SettingsDep) -> ConfigOut:
    """What the UI needs to know before anyone signs in."""
    return ConfigOut(
        demo_mode=settings.llm_provider == "fake",
        voice_enabled=settings.voice_provider != "off",
        data_sent_to=[*MODEL_HOSTS[settings.llm_provider], *VOICE_HOSTS[settings.voice_provider]],
    )

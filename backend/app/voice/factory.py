from app.core.config import Settings
from app.voice.fake import FakeSpeechProvider
from app.voice.gyani import GyaniSpeechProvider
from app.voice.provider import SpeechProvider


def gyani_keys(settings: Settings) -> list[str]:
    """The comma-separated keys in their order, without blanks and repeats."""
    listed = settings.voice_provider_api_key.get_secret_value().split(",")
    return list(dict.fromkeys(key.strip() for key in listed if key.strip()))


def build_speech(settings: Settings) -> SpeechProvider | None:
    """None when voice is switched off."""
    match settings.voice_provider:
        case "gyani":
            keys = gyani_keys(settings)
            if not keys:
                raise ValueError("VOICE_PROVIDER=gyani needs VOICE_PROVIDER_API_KEY")
            return GyaniSpeechProvider(keys, settings.voice_name)
        case "fake":
            return FakeSpeechProvider()
        case "off":
            return None

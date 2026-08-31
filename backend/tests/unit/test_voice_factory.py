import pytest

from app.voice import factory
from tests.conftest import SettingsFactory


@pytest.mark.parametrize(
    ("setting", "keys"),
    [
        ("one", ["one"]),
        ("one,two", ["one", "two"]),
        (" two, one ,,two,\n three ,", ["two", "one", "three"]),
    ],
)
def test_keys_are_separated_by_commas(
    make_settings: SettingsFactory, setting: str, keys: list[str]
) -> None:
    assert factory.gyani_keys(make_settings(voice_provider_api_key=setting)) == keys


def test_gyani_gets_every_key(
    make_settings: SettingsFactory, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(factory, "GyaniSpeechProvider", lambda *arguments: arguments)
    settings = make_settings(
        voice_provider="gyani", voice_provider_api_key="one,two", voice_name="Shlok"
    )
    assert factory.build_speech(settings) == (["one", "two"], "Shlok")


@pytest.mark.parametrize("setting", ["", " , "])
def test_gyani_needs_a_key(make_settings: SettingsFactory, setting: str) -> None:
    settings = make_settings(voice_provider="gyani", voice_provider_api_key=setting)
    with pytest.raises(ValueError, match="VOICE_PROVIDER_API_KEY"):
        factory.build_speech(settings)

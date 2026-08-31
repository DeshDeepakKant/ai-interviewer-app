"""Only Render reads render.yaml, so a mistake there would first show when a deployment fails."""

import yaml

from app.core.config import REPO_ROOT, Settings


def test_every_service_gets_the_required_settings_and_no_unknown_ones() -> None:
    required = {name for name, field in Settings.model_fields.items() if field.is_required()}
    blueprint = yaml.safe_load((REPO_ROOT / "render.yaml").read_text())
    ours = [service for service in blueprint["services"] if service["type"] != "keyvalue"]
    assert ours
    for service in ours:
        names = {variable["key"].lower() for variable in service["envVars"]}
        assert required <= names
        # Settings ignores a name it does not know, so a misspelled one would go unnoticed
        assert names <= set(Settings.model_fields)

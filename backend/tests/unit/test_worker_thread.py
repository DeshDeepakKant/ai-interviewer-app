"""The worker inside the API process. Jobs really running there: integration/test_worker_in_api"""

import asyncio
import threading

import pytest

from app.workers import worker
from tests.conftest import SettingsFactory


async def test_it_starts_again_after_a_failure_and_ends_with_the_api(
    make_settings: SettingsFactory,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(worker, "RESTART_DELAY_S", 0)
    failures = 0
    async with asyncio.timeout(10), worker.worker_thread(make_settings()):
        while failures < 3:  # nothing listens on the Redis port of these settings
            await asyncio.sleep(0.01)
            failures = caplog.text.count("The worker stopped")
        assert "worker" in [thread.name for thread in threading.enumerate()]

    assert "worker" not in [thread.name for thread in threading.enumerate()]

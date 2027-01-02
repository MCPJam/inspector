"""Context variables set around a sync-API call reach the call."""

from __future__ import annotations

import mcpjam
from mcpjam._runtime import remote


def test_call_timeout_reaches_a_sync_call() -> None:
    driver = remote.default_driver_sync()

    async def read_timeout() -> object:
        return remote._timeout.get()

    with mcpjam.call_timeout(7.0):
        assert driver.block_on(read_timeout()) == 7.0
    assert driver.block_on(read_timeout()) is ...

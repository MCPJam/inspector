"""The tracer's sync cases. ``MCPJAM_NESTED_RUNS`` repeats the nested case
(CI sets 50 on Windows); each repeat uses a fresh driver and a 60 s limit."""

from __future__ import annotations

import os
import threading
from typing import Any

import mcpjam
from conftest import accept_all, runner_config
from mcpjam import sync_api


def _run_once(fixtures: dict[str, str], label: str) -> tuple[dict[str, Any], int]:
    selected: list[Any] = []

    def select_form_schema(params: dict[str, Any]) -> Any:
        selected.append(params)
        return params["requestedSchema"]

    manager = sync_api.MCPClientManager()
    manager.set_mrtr_input_collector("fixture", accept_all, select_form_schema)
    manager.connect_to_server(
        "fixture", {"url": fixtures["mrtr"], "mcp_protocol_version": "2026-07-28", "timeout": 10_000}
    )
    runner = sync_api.HostRunner(runner_config(fixtures, manager.get_tools(), manager))

    def execute(executor: sync_api.HostExecutor, _context: sync_api.EvalExecutionContext) -> None:
        # A plain function on its own thread, calling the sync runner while
        # four others do the same and the selector callback arrives.
        assert executor.run("please confirm").text == "confirmed"

    suite = sync_api.EvalSuite({"name": label})
    suite.add(sync_api.EvalTest({"id": "confirms", "name": "confirms", "execute": execute}))
    result: dict[str, Any] = suite.run(runner, {"iterations": 5, "concurrency": 5})
    manager.disconnect_all_servers()
    return result, len(selected)


def test_sync_execute_calls_the_sync_runner_at_concurrency_5_while_callbacks_arrive(
    fixtures: dict[str, str],
) -> None:
    runs = int(os.environ.get("MCPJAM_NESTED_RUNS", "1"))
    for attempt in range(runs):
        mcpjam.close()  # a fresh driver for every run
        outcome: dict[str, Any] = {}

        def run(outcome: dict[str, Any] = outcome, label: str = f"sync-{attempt}") -> None:
            try:
                outcome["value"] = _run_once(fixtures, label)
            except BaseException as error:  # noqa: BLE001 - re-raised on the test's thread below
                outcome["error"] = error

        thread = threading.Thread(target=run, daemon=True)
        thread.start()
        thread.join(60)
        assert not thread.is_alive(), f"run {attempt + 1} of {runs} hung for 60 s"
        if "error" in outcome:
            raise outcome["error"]
        result, selected = outcome["value"]
        assert result["aggregate"]["successes"] == 5, result["aggregate"]
        assert selected == 5

# mcpjam

Test and evaluate MCP servers from Python. `mcpjam` is the Python form of
[`@mcpjam/sdk`](https://www.npmjs.com/package/@mcpjam/sdk): the same classes,
functions and results, run by the same engine. A Python test exercises exactly
the code a TypeScript test does.

## Install from source

PyPI's `mcpjam` 0.0.1 is a placeholder. Use a fresh checkout of
[MCPJam/inspector](https://github.com/MCPJam/inspector) with Python 3.11+
and Node.js 24+. From the repository root, create and activate a virtual
environment using the commands for your platform.

**macOS or Linux (Bash)**

```bash
python3 -m venv .venv
source .venv/bin/activate
```

**Windows (Git Bash)**

```bash
py -3 -m venv .venv
source .venv/Scripts/activate
```

On all platforms, install the SDK and build the driver in the same shell.

```bash
python -m pip install -e ./python
npm ci --legacy-peer-deps -w @mcpjam/sdk -w @mcpjam/evaluators
npm run build:driver -w @mcpjam/sdk
export MCPJAM_NODE_PATH="$(node -p 'process.execPath')"
export MCPJAM_DRIVER_PATH="$(node -p 'require.resolve("./sdk/driver-dist/driver.mjs")')"
```

In a new shell, activate the virtual environment and repeat both `export`
commands from the repository root. The source install uses these paths to
find Node.js and the SDK's engine.

## Quickstart

Connect to a server, give a model its tools, and check what the model called:

```python
import os
from mcpjam import sync_api

manager = sync_api.MCPClientManager()
manager.connect_to_server("server", {"url": "https://your-server.example/mcp"})

runner = sync_api.HostRunner({
    "model": "openai/gpt-5-mini",
    "api_key": os.environ["OPENAI_API_KEY"],
    "tools": manager.get_tools(),
    "mcp_client_manager": manager,
})
result = runner.run("What's the weather in Lima?")
assert result.has_tool_call("forecast")
manager.disconnect_all_servers()
```

`examples/` has this script and three more.

- [`in_process_tools.py`](examples/in_process_tools.py) runs a local weather
  server without a model key. Install the official MCP SDK with
  `python -m pip install "mcp>=2"`, then run `python python/examples/in_process_tools.py`
  from the repository root. You should see `sunny in Lima`.
- `test_evals_with_pytest.py` shows eval cases as pytest items.
- `run_suite_file.py` runs a suite file and writes JUnit XML. Use
  `--server-name NAME` if the file's target is not named `server`.

## Two APIs

`mcpjam.sync_api` blocks; `mcpjam` itself is async. They have the same
classes and members:

```python
import mcpjam

manager = mcpjam.MCPClientManager()
await manager.connect_to_server("server", {"url": "https://your-server.example/mcp"})
tools = await manager.get_tools()
```

The names are the TypeScript ones in snake_case (`connectToServer` is
`connect_to_server`). Options are dicts with snake_case keys, or the generated
pydantic models that check them. Results are dicts in the engine's own shape,
so their keys stay camelCase (`result["content"][0]["text"]`).

In the async API, callbacks may be `async def`. They run on the event loop of
the call that caused them, so objects your async fixtures created work inside
them. Plain functions run on a thread of their own. In the sync API, callbacks
are plain functions.

## Evals

```python
from mcpjam import sync_api

def asks_for_weather(executor, context):
    executor.run("What's the weather in Lima?")

test = sync_api.EvalTest({
    "id": "c_q3Zr8LwVb2xNc5TjKp0Ha",  # mint once with mcpjam.mint_case_id(), then commit it
    "name": "checks the forecast",
    "execute": asks_for_weather,
    "expected_tool_calls": [{"tool_name": "forecast", "arguments": {"city": "Lima"}}],
})
result = test.run(runner, {"iterations": 10, "concurrency": 2})
print(result["successes"], "of", result["iterations"])
```

`EvalSuite` groups cases into one run. With `MCPJAM_API_KEY` set, runs are
saved to MCPJam, where results are compared over time.

## pytest

Installing `mcpjam` adds a pytest plugin. Each case becomes a test item, and a
gate item checks the whole run against a policy:

```python
from mcpjam.pytest import eval_suite

test_weather = eval_suite(suite, executor="runner", run={"iterations": 25},
                          gate={"minimum_pass_rate": 0.9})
```

`executor` names a fixture that returns a `HostRunner`. The suite runs once,
however many items it has. If the run fails, every item reports a setup error.
A gate that can't be decided fails, marked inconclusive in JUnit XML.

With pytest-xdist, use `--dist loadfile`, `--dist loadscope`, or
`--dist loadgroup`. These keep a suite on one worker, so it makes one MCPJam
run. The plugin refuses modes that would split or repeat a suite.

## Servers in your test process

`serve_in_process` (async) and `serve_in_process_sync` serve an official-SDK
`MCPServer`, a FastMCP server or any ASGI app on a private local port. Your
monkeypatches, fakes and breakpoints inside the server keep working. A
per-server token keeps anything else from calling it.

```python
with mcpjam.serve_in_process_sync(server) as served:
    manager.connect_to_server("local", served.config)
```

## Suite files

`run_suite_file` runs a suite file the way `mcpjam test` does. It returns the
verdict, and a report that `render_structured_run_json`,
`render_structured_run_junit_xml`, `render_structured_run_html` and
`format_local_eval_run_summary` render. Pass provider keys for your own
inference (`"inference": {"mode": "byok", "provider_keys": {...}}`). For
MCPJam-hosted inference, pass a `resolve_mcpjam` function.

## Conformance, events and more

The rest of `@mcpjam/sdk` is here too, under the same names in snake_case:

- **Conformance:** `run_conformance` checks a server against the MCP spec,
  OAuth, MCP Apps and Tasks; `run_events_conformance` checks MCP Events.
- **Events:** the manager's `*_server_events` methods, `EventsCoordinator`,
  `MemoryEventInbox` and `EventsPushRuntime` subscribe by poll, push or webhook.
- **Host compatibility:** `derive_server_requirements`, `evaluate_host_compat`
  and `evaluate_all_hosts` say which hosts can run a server's widgets.
- **OAuth emulation:** `derive_oauth_emulation` and
  `run_emulated_oauth_preflight` run the OAuth flow a host's profile describes
  against a server.
- **Muse readiness:** `gather_muse_readiness_evidence` and
  `grade_muse_readiness` grade a server for submission.

## Errors

- **Engine errors:** raised as `mcpjam.EngineError` subclasses, such as
  `SuiteFileRunError` and `EvalReportingError`. `engine_code` is the engine's
  code; `code` is reserved for the driver protocol.
- **Driver problems:** a missing Node or a closed connection raise their own
  `mcpjam` errors, with the driver's recent output attached.

## Where Python differs

- No `AbortSignal`: an option that takes one in TypeScript has no Python form.
- `EvalRunReporter.add_from_run` takes the `EvalTest` (or `EvalSuite`) whose
  last run to convert, not the run's result object.
- `mcpjam.__engine_version__` names the `@mcpjam/sdk` version inside the
  package, and `mcpjam.__version__` the package's own version.
- `None` in an option means it isn't set. Only a field that takes null, such
  as an events poll's `cursor`, sends `None` as null.
- `gather_muse_readiness_evidence` dials the server only when you pass
  `"dial": True`, where TypeScript takes `fetchFn: fetch`.

## Platform wheels

Platform wheels bundle Node.js and the SDK's engine. The wheel build targets
Linux (x86_64 and aarch64, glibc 2.28+), macOS 13.5+ (Intel and Apple silicon)
and Windows (x64 and Arm64).

## Development

The package lives in `python/` in the
[MCPJam inspector repository](https://github.com/MCPJam/inspector).
Generated code under `src/mcpjam/_generated/` comes from the engine's
protocol. Regenerate it, never edit it:

- `npm run generate -w @mcpjam/python`
- `uv run python scripts/generate_sync.py`

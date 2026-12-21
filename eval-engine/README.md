# @mcpjam/eval-engine

The MCPJam app's eval engine on its own. `mcpjam test` (`@mcpjam/cli`) and
the Python SDK's `run_suite_file` run each case of a suite file on it, so a
file gets the same per-turn grading, step and time limits, and verdicts on
your machine as in the app. It installs what the engine needs and none of the
Inspector app.

You don't install it yourself for `mcpjam test`: `@mcpjam/cli` depends on it.
For the Python SDK, install it where the run starts:

```bash
npm install --save-dev @mcpjam/eval-engine
```

It is built from the Inspector's source (`mcpjam-inspector/server/eval-engine.ts`)
and released with `@mcpjam/inspector`, at the same version.
`@mcpjam/inspector/eval-engine` keeps exporting the same engine for 3.x.

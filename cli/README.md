# @mcpjam/cli

Test, debug, and validate MCP servers locally, or manage MCPJam Cloud via `mcpjam cloud`. Health checks, OAuth conformance, tool-surface diffing, and structured triage from the terminal or CI.

## Install

```bash
npm i -g @mcpjam/cli
```

Or run without installing:

```bash
npx -y @mcpjam/cli@latest --help
```

## Agent skills

Coding agents should install a skill before driving the CLI. `mcp-inspector` covers the local commands; `mcpjam-cloud` covers `mcpjam cloud`, including hosted eval runs, polling, triage and credit limits.

```bash
npx skills add mcpjam/inspector --skill mcp-inspector
npx skills add mcpjam/inspector --skill mcpjam-cloud
```

## Commands

Local MCP testing stays at the top level. Most account-bound commands live under `mcpjam cloud`; hosted readiness is the root-level exception. See the [4.0 migration guide](https://docs.mcpjam.com/cli/migration).

```
$ mcpjam --help

Usage: mcpjam [options] [command]

Test, debug, and validate MCP servers locally, or manage MCPJam Cloud via
`mcpjam cloud`. Health checks, OAuth conformance, tool-surface diffing, and
structured triage from the terminal or CI.

Options:
  -v, --version          output the CLI version
  --timeout <ms>         Request timeout in milliseconds (default: 30000)
  --rpc                  Include RPC logs in JSON output
  --quiet                Suppress non-result progress output
  --no-telemetry         Disable anonymous usage telemetry
  --format <format>      Output format
  -h, --help             display help for command

Local MCP testing:
  test [options] <file>  Run a suite file locally against your MCP servers (BYOK
                         or MCPJam-hosted inference). Results are never
                         uploaded.
  server                 Inspect MCP server connectivity and capabilities
  tools                  List and invoke MCP server tools
  resources              List and read MCP resources
  skills                 Inspect the Agent Skills an MCP server serves
                         (SEP-2640). For your project's Cloud Skills, see
                         `mcpjam cloud skills`.
  subscriptions          Open a long-lived MCP subscription and stream its
                         notifications (2026-07-28 subscriptions/listen, with a
                         legacy fallback)
  compat [options]       Check whether an MCP server's tools and widgets work on
                         each AI host (Claude, ChatGPT, Cursor, Copilot, Codex,
                         Goose, …)
  prompts                List and fetch MCP prompts
  apps                   Validate MCP Apps metadata and resource wiring
  tasks                  Create, inspect and drive MCP Tasks (legacy 2025-11-25
                         and SEP-2663), and validate a server's tasks wire
                         behavior
  events                 List, poll, watch, subscribe to and conformance-check
                         MCP Events (poll, push and webhook)
  oauth                  Run MCP OAuth login, proxy, and conformance flows
  xaa                    Run the Cross-App Access (ID-JAG) debugger against an
                         MCP server
  protocol               MCP protocol inspection and conformance checks
  conformance            Run MCPJam conformance suites and optionally upload
                         results
  readiness              Grade a server or plugin against a publisher's
                         directory

MCPJam Cloud:
  cloud [options]        MCPJam Cloud account commands (login, projects, evals,
                         tunnels). Local MCP testing stays at the top level —
                         `mcpjam oauth login` is MCP OAuth; `mcpjam cloud login`
                         is your MCPJam account.
  registry               Search MCP directories and curated cards, then install
                         into a Cloud project

CLI:
  inspector              Start or attach to the local MCPJam Inspector
  browser                Drive a local or cloud browser and read its session
                         trace
  mcp                    Run MCPJam as an MCP server over stdio, so MCP clients
                         (Claude Desktop, Claude Code, Cursor, ...) can connect
                         to, exercise, and debug other MCP servers
  telemetry              Inspect and configure anonymous CLI telemetry

Commands:
  help [command]         display help for command
```

`mcpjam oauth login` authenticates against an MCP server. `mcpjam cloud login` authenticates your MCPJam account. Run `mcpjam cloud --help` for the Cloud groups.

## Quick start

```bash
# Probe: is the server reachable? What transport? Is OAuth configured?
mcpjam server probe --url https://your-server.com/mcp

# Health check: MCP handshake, tool/resource/prompt sweep, exit code 0 or fail
mcpjam server doctor --url https://your-server.com/mcp --access-token $TOKEN

# OAuth login
mcpjam oauth login --url https://your-server.com/mcp --protocol-version 2025-11-25

# MCP Apps conformance
mcpjam apps conformance --url https://your-server.com/mcp --access-token $TOKEN

# Render a UI-capable tool result in Inspector
mcpjam tools call --url https://your-server.com/mcp --access-token $TOKEN \
  --tool-name create_view --tool-args @params.json --ui --quiet --format json

# List tools with full schemas
mcpjam tools list --url https://your-server.com/mcp --access-token $TOKEN --format json

# MCP Events: what does the server offer, and stream one as NDJSON for a minute
mcpjam events list --url https://your-server.com/mcp
mcpjam events watch comment.created --url https://your-server.com/mcp \
  --event-args '{"document_id":"doc_1"}' --duration 60
mcpjam events conformance --profile beta --url https://your-server.com/mcp \
  --checks events-capability-declared,events-list-shape

# Run MCPJam itself as a stdio MCP server (for Claude Desktop, Claude Code, Cursor, ...)
mcpjam mcp

# MCPJam Cloud (account-bound)
mcpjam cloud login
mcpjam cloud projects list
mcpjam cloud eval run --suite smoke
```

The CLI selects Events Beta when the server declares `io.modelcontextprotocol/events` on MCP `2026-07-28`. Use `--profile draft` or `--profile chatgpt` to exercise the corresponding top-level `capabilities.events` contract. Webhook conformance requires a receiver the MCP server can reach. Run `mcpjam events conformance --help` for receiver options.

## Why

MCP servers don't have built-in health checks, OAuth conformance tests, or deploy-time regression detection. `mcpjam` adds those.

## What it does

### CI gate on every deploy

Run `server doctor` in your pipeline. It probes connectivity, runs the MCP handshake, and sweeps every tool, resource, and prompt. Exit code 0 or the build fails.

```bash
mcpjam server doctor --url $MCP_SERVER_URL --access-token $TOKEN --format json
```

### Catch breaking changes before they ship

`server export` snapshots your entire tool surface as diffable JSON. A renamed parameter or changed description shows up in the diff.

```bash
mcpjam server export --url $URL --access-token $TOKEN > before.json
# deploy...
mcpjam server export --url $URL --access-token $TOKEN > after.json
diff <(jq -S . before.json) <(jq -S . after.json)
```

### OAuth conformance across the full matrix

Cover the full registration × protocol version × auth mode matrix from a single config file. Outputs JUnit XML.

```bash
mcpjam oauth conformance-suite --config ./oauth-matrix.json --reporter junit-xml > report.xml
```

### Verify tokens work end-to-end

OAuth can succeed while `tools/list` returns 401 because the audience, scope, or session init is wrong. `--verify-call-tool` completes the full chain (OAuth, MCP connect, tool call) and reports which step fails.

```bash
mcpjam oauth conformance --url $URL --protocol-version 2025-11-25 \
  --registration dcr --verify-call-tool your_critical_tool
```

### Protocol version compatibility

MCP has shipped three protocol versions (2025-03-26, 2025-06-18, 2025-11-25). Clients upgrade on their own schedule. Declare the version matrix once and test on every push.

```json
{
  "flows": [
    { "label": "2025-03-26/dcr", "protocolVersion": "2025-03-26", "registrationStrategy": "dcr" },
    { "label": "2025-06-18/dcr", "protocolVersion": "2025-06-18", "registrationStrategy": "dcr" },
    { "label": "2025-11-25/cimd", "protocolVersion": "2025-11-25", "registrationStrategy": "cimd" }
  ]
}
```

### Structured debug artifacts

`--debug-out` captures a JSON artifact with every request and response in the OAuth and MCP flow. Attach it to a ticket instead of writing reproduction steps.

```bash
mcpjam oauth login --url $URL --protocol-version 2025-11-25 \
  --registration dcr --debug-out oauth-debug.json
```

### Incident triage

Separate your failures from host-side failures. `--rpc` records what your server returned (transport type, status codes, raw JSON-RPC pairs) as a structured artifact for postmortems.

```bash
mcpjam server doctor --url $URL --access-token $TOKEN --rpc --out incident-triage.json
```

### Tool surface audit

Pipe the full schema inventory into your own linter, review it in a PR, or check whether descriptions are clear enough for tool selection.

```bash
mcpjam tools list --url $URL --access-token $TOKEN --format json \
  | jq '.tools[] | {name, description, inputSchema}'
```

### JSON input ergonomics

JSON-valued flags accept inline JSON, `@path`, or `-` for stdin:

```bash
mcpjam tools call --url $URL --access-token $TOKEN \
  --tool-name search_docs --tool-args @params.json --quiet --format json

echo '{"query":"setup guide"}' | mcpjam tools call --url $URL --access-token $TOKEN \
  --tool-name search_docs --tool-args - --quiet --format json
```

Use `--format json|human` for the raw command result. Use `--reporter json-summary|junit-xml` on conformance and diff commands when CI needs a report artifact. `server validate` uses `--debug-out` for validation artifacts.

## Telemetry

By default, `mcpjam` sends command-level events to PostHog to measure CLI usage and reliability. Events include the command/subcommand name, success/failure, exit code, an outcome enum (`ok`, `check_failed`, `error`, `usage_error` or `interrupted`), duration, CLI version, Node version, OS, CPU architecture, transport type (`http` or `stdio`), `platform: "cli"`, and coarse CI metadata (`is_ci` and a provider enum such as `github_actions`). A usage error names only the registered command path it matched, or `(unknown)`. Conformance commands also send one `conformance_run_triggered` event per run, with `run_source: "cli"`, the suite family (`protocol`, `oauth`, `apps`, `tasks`, `events` or `run`), whether it was one test or a suite, and the CLI version. `mcpjam mcp` sends one `cli_mcp_tool_called` event per tool call, with the name of the MCPJam tool that was called (such as `call_tool`), success, a safe error code and duration. It never sends the names of the tools on the server you are testing.

The first command with telemetry enabled writes `telemetry.json` with `enabled: true` and a random install UUID. This ID links events from the same installation. PostHog receives the source IP address of the request and can store it with the event. The address may belong to a shared network, proxy or CI runner.

The file lives in the platform cache directory used for update checks. The CLI telemetry payload excludes raw argv, URLs, hostnames, ports, tokens, headers, environment values, working directories, file paths, tool/resource/prompt names, error messages, stack traces, repository names, branch names, workflow names, or CI job ids.

Disable telemetry for one invocation with `--no-telemetry`, or persistently with:

```bash
mcpjam telemetry disable
```

Check or re-enable it with:

```bash
mcpjam telemetry status
mcpjam telemetry enable
```

Set `DO_NOT_TRACK=1` or `MCPJAM_TELEMETRY_DISABLED=1` to disable telemetry through the environment. Set `MCPJAM_TELEMETRY_DEBUG=1` to print the sanitized telemetry payload to stderr instead of sending it.

## GitHub Actions

```yaml
name: MCP Health Check

on:
  push:
    branches: [main]
  pull_request:

jobs:
  mcp-doctor:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: OAuth login (headless)
        run: |
          set -euo pipefail
          npx -y @mcpjam/cli@latest oauth login \
            --url ${{ secrets.MCP_SERVER_URL }} \
            --protocol-version 2025-11-25 \
            --registration dcr \
            --auth-mode headless \
            --format json > /tmp/oauth-result.json
          TOKEN=$(jq -r '.credentials.accessToken // empty' /tmp/oauth-result.json)
          rm -f /tmp/oauth-result.json
          if [ -z "$TOKEN" ]; then
            echo "::error::OAuth login did not return an access token"
            exit 1
          fi
          echo "::add-mask::$TOKEN"
          echo "MCP_TOKEN=$TOKEN" >> "$GITHUB_ENV"

      - name: Run doctor
        run: npx -y @mcpjam/cli@latest server doctor --url ${{ secrets.MCP_SERVER_URL }} --access-token $MCP_TOKEN --format json
```

If you already have a refresh token, you can skip the login step and pass it directly:

```bash
mcpjam server doctor --url $URL --refresh-token $REFRESH_TOKEN --client-id $CLIENT_ID --client-secret $CLIENT_SECRET --format json
```

See the full [CI documentation](https://docs.mcpjam.com/cli/ci) for all authentication options.

## Documentation

Full docs at [docs.mcpjam.com/cli](https://docs.mcpjam.com/cli).

### Choosing an event per conformance check

Existing scripts keep one shared trigger for matching targets. For example, this command calls the tool once when both checks share a webhook subscription.

```sh
mcpjam events conformance --url https://example.com/mcp --public-url https://hooks.example.com \
  --checks events-delivery-signature,events-delivery-content-type \
  --target webhook=order.created --trigger-tool create_order
```

To run each check independently, save this JSON as `checks.json`.

```json
{
  "events-delivery-signature": {
    "eventName": "order.created",
    "trigger": {"kind": "tool", "toolName": "create_order"}
  },
  "events-delivery-content-type": {
    "eventName": "order.shipped",
    "trigger": {"kind": "url", "url": "https://example.com/test/ship", "body": {}}
  }
}
```

```sh
mcpjam events conformance --url https://example.com/mcp --public-url https://hooks.example.com \
  --checks events-delivery-signature,events-delivery-content-type --check-inputs @checks.json
```

The second command calls one tool and sends one POST. Identical triggers also run twice and can create two orders. Forward the public URL to the CLI receiver. Use `"trigger": {"kind": "wait"}` to wait without sending a request. Set subscription `arguments` and `waitForEventMs` beside `eventName`, and `delayMs` inside a tool or URL trigger.

`events-5` (a rule check, so it runs only with `MCPJAM_CONFORMANCE_EVENTS_ENABLED=1`) needs your server's replay limit: how many missed events it sends at most when a client comes back with an old cursor. Give it with `--replay-limit`, or as `replayLimit` beside `eventName`. The check calls your trigger until one more event than that has arrived, so a limit of 100 needs 101 events.

```sh
MCPJAM_CONFORMANCE_EVENTS_ENABLED=1 mcpjam events conformance --url https://example.com/mcp \
  --checks events-5 --trigger-tool create_order --replay-limit 100
```

In the SDK, keep the existing `targets` option for shared actions. To migrate, replace it with `checkInputs` using the same JSON object. Keep `checkIds` for the selection. Read each result in `result.byCheck[checkId]`. Missing or blank names need input, even when there is only one compatible event. An empty map disables automatic selection. Do not combine the map with legacy targets, event arguments or shared triggers.

## Maintaining the standalone package

The CLI bundles the SDK, providers and Inspector's shared evaluation engine at
build time. Existing installs keep those versions until the CLI is upgraded.
Include an `@mcpjam/cli` changeset when an SDK, provider or Inspector-only fix
affects code shipped in the CLI, including security fixes. Rebuild the SDK
first, then run `npm run test:fast -w @mcpjam/cli` from the repository root.
The release workflow smoke-tests the tarball and checks its integrity again
before publishing. A mismatch requires a new build and smoke test.

### Starting Inspector from the standalone CLI

`mcpjam inspector start` attaches to a healthy local instance, including one
running a different version. It leaves that instance in place. If none is
running, the CLI uses a locally resolved Inspector start script when available.
Otherwise it runs `npx -y @mcpjam/inspector@latest`. That first download can
be large. The default startup limit for npx is three minutes. To change it,
use `mcpjam --timeout 240000 inspector start` (milliseconds).

If npm access is blocked, start Inspector separately on a machine with the
package installed and run the CLI there. The standalone CLI can run
`mcpjam test` and `mcpjam apps conformance` without starting Inspector.

# Client parts fixture

One deterministic MCP server with every part of a client page, for HARN-266's
checks: an App in the Apps sidebar with a quick action, an App beside the
conversation, App settings, a resource to @-mention, a form question, a write
that needs approval, and an App that offers its own tool. It is written as a
stored mock definition (`definition.ts`), so MCPJam can serve it on Jamroom,
and `server.ts` serves the same definition on this machine.

## Run it

Commands run from `mcpjam-inspector/`.

- **Jamroom (hosted):** hosted MCPJam reaches no private address, so save the
  definition as a mock made from nothing, with `mock-servers-enabled` among the
  environment's flags. Print the definition with
  `npx tsx test-servers/client-parts/server.ts --definition` and pass it to
  `create_mock_server` with the name `client-parts-fixture`. MCPJam serves it
  at `/api/web/mock-mcp/<mockId>`.
- **Locally:** `npx tsx test-servers/client-parts/server.ts --port 3115` serves
  `http://127.0.0.1:3115/mcp`, for `qa:start --local`. Its records start again
  from the seed each time it starts.

## What the server received

Each part leaves evidence a test can read without trusting the page:

| Part | Declared as | Evidence |
| ---- | ----------- | -------- |
| Global entry point | `open_board`, `_meta["openai/ui"].entrypoints` `global` | `list_received` part `global-entry` |
| Quick action | on that entry point, calling `add_card` | part `quick-action`, title `Quick card` |
| Thread entry point | `open_panel`, entrypoint `thread` | part `thread-entry` |
| App settings | capability `openai/settings`: `read_settings`, `update_settings` | `read_settings` returns the saved value |
| Mention resource | capability `openai/mentions`: `search_mentions`, finding `notes://client-parts/kickoff` | part `mention-search`, with the query |
| Form question | `pick_priority` asks a form with a `priority` choice | its result echoes the action and answer it received |
| Gated write | `send_report`, not read-only | part `gated-write`: one record per send that ran |
| App-provided tool | `show_tally`; its App registers `read_tally` | part `app-tool-host`; the run records the `widget_call_tool` call |
| A click inside an App | each App's button calls `record_app_click` | part `app-click`, with the App |

`list_received`, `record_app_click`, `add_card` and the settings and mention
tools are visible to Apps only, so MCPJam keeps them off the model's tool list.
`list_received` takes `{ "part": "<part>" }` and answers `{ "records": [...] }`.
On Jamroom, records are shared by the mock's version: compare counts before and
after a check, or save a new mock for a clean count.

The form question needs MCP 2026-07-28, which MCPJam negotiates with a mock
unless the client pins an earlier revision. A mock keeps no session, so on an
earlier revision `pick_priority` answers with an error that names the revision.

## The fixed swarm suite

`swarm-suite.json` is the suite check V15 runs before and after each switch:
three personas and one goal per client part. `swarm`, each `personas` entry and
each `goals[].create` are the bodies `create_swarm`, `create_persona` and
`create_goal` take. Add the persona and swarm ids MCPJam assigns (`persona` and
`swarm`, or `personaId` and `swarmId` over REST) and the environment that
serves the mock (`environmentIds`, or `compose: { "server": "client-parts-fixture" }`
with the MCP tool).

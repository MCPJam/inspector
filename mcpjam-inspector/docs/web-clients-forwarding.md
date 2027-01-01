# Web clients forwarding endpoint

Claude web and ChatGPT web (HARN-129) run the vendor's own MCP client. It
reaches the project's MCP server through the Inspector at `/mcp/<connectorId>`
(`server/services/web-clients/forwarding-endpoint.ts`), which:

- forwards Streamable HTTP unchanged: the request body byte for byte, the MCP
  request headers (`accept`, `content-type`, `mcp-session-id`,
  `mcp-protocol-version`, `last-event-id`, `mcp-method`, `mcp-name`,
  `mcp-param-*`, `user-agent`), with the vendor's `authorization` replaced by
  the project's credential. Answers, JSON or SSE, come back unchanged with only
  the server's MCP headers. It is mounted ahead of the global middleware, so no
  security, CORS, indexing or request id header is added;
- gates `tools/call`: a call goes upstream only while a turn window is open on
  the connector (`turn-windows.ts`) and its `approve` hook allows it. Anything
  else passes at any time. A refused call gets a JSON-RPC error with the same id
  and nothing reaches the server. A batch with a refused call is held whole;
- writes every forwarded call to the ledger (`tool-call-ledger.ts`) before
  sending it and settles it from the answer, inside an SSE stream too: `result`,
  `error`, or `lost` when the answer never arrived. With the backend configured
  (hosted), the call is first recorded in the backend's ledger, which recovery
  reads after a restart, and a call that can't be recorded there is refused;
- records every frame on the RPC log bus and the shared sink under
  `web-client:<turnId>` (or `web-client:outside-turn:<digest>`: a capability
  connector's id is its credential, so logs name connectors by a digest), and the
  client's identity from `initialize` or each request's `_meta` (2026-07-28),
  with its user agent.

An `oauth` connector needs an AuthKit access token issued for the connector's
URL, and the user must be allowed to use the project; without one the answer is
`401` with `WWW-Authenticate: Bearer resource_metadata=...`, and the metadata is
served at `/.well-known/oauth-protected-resource/mcp/<connectorId>`. A
`capability` connector treats its unguessable id as the credential and is for
internal tests only. Every connector answers `404` unless
`web-clients-enabled` is on for the member who created it.

## Run Claude web or ChatGPT web from a local Inspector

A local Inspector (`npx @mcpjam/inspector`, or `npm run dev:worktree -w
@mcpjam/inspector -- <N> --no-worker`) runs Claude web and ChatGPT web turns
itself (`local-web-client-environment.ts`) for a signed-in member who has the
PostHog flag `web-clients-enabled`. The desktop app also needs
`web-clients-desktop`, which only the Inspector reads; the backend forwards
only `email` to PostHog, so a `platform` condition on `web-clients-enabled`
would turn it off everywhere. There is no flag file, tunnel or setting to
prepare:

- **The flag is per member.** Each turn, and each request the forwarding
  endpoint answers, asks PostHog about the member who started it (for a
  forwarded request, the member who created the connector). A guest or a
  member without the flag gets a refusal saying the feature isn't on for the
  account. A flag file (`MCPJAM_FEATURE_FLAGS_FILE`) still overrides PostHog.
- **The public address is maintained automatically.** The vendor's MCP client reaches the
  connector through MCPJam's relay under the `web-clients` scope. The
  Inspector connects it when a web client pane opens or the first turn
  starts, reconnects after a network drop, and renews its grant before it
  expires. The relay admits only `/mcp/<connectorId>` and the protected
  resource metadata paths. Self-hosted setups that already serve the
  Inspector on a public HTTPS origin set `MCPJAM_INSPECTOR_PUBLIC_URL`
  instead, and the relay is not used.
- **Sign-in starts from the Playground.** A prompt sent while the vendor
  account is signed out waits, a sign-in window opens on the vendor's
  profile, and the prompt sends once sign-in finishes. The window is
  Playwright's Chromium started as a plain browser with no automation flags,
  so the member answers any human check themselves. Whether the account is
  signed in is read from the session cookie the profile holds; the site is
  never opened to find out. The profile lives in
  `~/.mcpjam/web-clients/<vendor>-profile`, or under
  `MCPJAM_WEB_CLIENTS_PROFILE_DIR` when set to a folder outside the
  repository (a turn refuses a profile inside it).
- **Chromium installs in the background** when the Inspector starts. A turn
  never waits on the install: while it runs, the turn stops with "The browser
  for Claude web and ChatGPT web is still installing (N%). Send your message
  again when it finishes." When the install failed or the executable is
  missing, the turn names `npx playwright install chromium`
  (`local-browser-launch.ts`). The failure kind is `browser_not_installed`,
  which recovery does not retry.

Each turn opens a browser window on the profile, adds the connector, sends
the prompt and closes the window. Set `MCPJAM_WEB_CLIENTS_HEADLESS=true` to
run without a window. A turn's browser drops Playwright's
`--enable-automation` flag so it reuses the profile's cookies, but nothing
answers a check for it: when the vendor asks for a sign-in or a human check,
the turn stops with "Needs sign-in" and the Playground offers sign-in again.

A server reaches the vendor's app with the URL and headers this Inspector
connects to it with, so a server must be connected over HTTP, with an access
token rather than a refresh token. Each server keeps one connector per vendor,
and a refreshed token replaces the old one in it. One turn at a time uses a
profile: a turn that finds it open in another Inspector or a sign-in window
stops as already running, and you send again once that one is done.

## Drive the vendor app by hand (engineering)

For debugging the endpoint without a turn, a local Inspector can register a
capability connector for any MCP server it can reach. This is an engineering
tool, not something members are asked to do.

1. Register the server. The session token is the one in the Inspector's access
   link (or set `MCPJAM_SESSION_TOKEN` before starting it). Headers are kept in
   the Inspector's memory and never echoed back.

   ```sh
   curl -s http://localhost:6274/api/web-clients/local-connectors \
     -H "X-MCP-Session-Auth: Bearer $SESSION_TOKEN" \
     -H 'content-type: application/json' \
     -d '{"upstreamUrl":"http://localhost:3000/mcp","headers":{"authorization":"Bearer <server token>"}}'
   # {"connectorId":"…","path":"/mcp/…"}
   ```

2. Add `<public origin>/mcp/<connectorId>` as a custom connector in the vendor
   app, where the public origin is the relay's or `MCPJAM_INSPECTOR_PUBLIC_URL`.
   The endpoint answers before the Inspector's host allowlist; the rest of the
   Inspector stays behind that allowlist and its session token.

3. Tool calls are refused until a turn window is open. The runtime opens one per
   turn; driving the vendor app by hand, open one yourself. It approves only
   the tools in `allowTools`, or every call when the body is `{}`:

   ```sh
   curl -s -X POST http://localhost:6274/api/web-clients/local-connectors/<connectorId>/turn \
     -H "X-MCP-Session-Auth: Bearer $SESSION_TOKEN" -H 'content-type: application/json' \
     -d '{"allowTools":["echo"]}'
   curl -s -X DELETE http://localhost:6274/api/web-clients/local-connectors/<connectorId>/turn \
     -H "X-MCP-Session-Auth: Bearer $SESSION_TOKEN"
   ```

`GET /api/web-clients/local-connectors` lists the registered connectors and
`DELETE /api/web-clients/local-connectors/<connectorId>` removes one. The
registry lives in the process: a restart forgets it, and the vendor app then
needs the connector removed and added again.

## Opening turn windows from the runtime

```ts
import { webClientTurnWindows } from "server/services/web-clients/turn-windows";

const window = webClientTurnWindows.open({
  connectorId,
  runId,
  approve: async (call) => decide(call), // MCPJam's tool-approval gate
});
try {
  // send the prompt in the vendor app and wait for the reply to finish
} finally {
  webClientTurnWindows.close(window.turnId);
}
```

`approve` receives the tool name, the raw arguments, the JSON-RPC id and
claude.ai's `_meta["claudecode/toolUseId"]`. A `{ allow: false, reason }`
answer is sent to the vendor as the error message, so write `reason` the way
`.agents/skills/ui-copy/SKILL.md` asks. Ledger entries hash the arguments with
`hashPayload(arguments ?? {})`; recovery finds a call with
`webClientToolCallLedger.find({ connectorId, toolUseId })`.

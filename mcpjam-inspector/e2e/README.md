# End-to-end tests (Playwright)

App-level Playwright smoke tests for the inspector. These are separate from the
vitest unit/integration suite (`npm test`) and from the widget browser-render
eval harness — this layer drives the real app in a browser.

## Run locally

```bash
MCPJAM_GUEST_SESSION_SHARED_SECRET=... npm run test:e2e -w @mcpjam/inspector
```

Playwright boots the inspector in production mode via its `webServer` config
(`npm run start -- --no-open` on `http://localhost:6274`), runs the specs, and
shuts the server down. The build artifacts must exist first — run
`npm run build -w @mcpjam/inspector` once if you have not built recently.

## Backend

A locally booted inspector runs against MCPJam's community backend, which runs
backend `main` and admits guests, never against production. A packaged build
reads `.env.production`, so the configs override every backend origin (Convex,
Convex HTTP actions, the guest authority, the WorkOS client) and launch Chromium
with production's hosts unresolvable. The values live in `community-backend.ts`;
`community-backend.spec.ts` fails if they stop taking effect.

Guests are minted by the community backend itself, which is why a local boot
needs its guest-session secret in `MCPJAM_GUEST_SESSION_SHARED_SECRET`.

## Run against a deployed URL

Set `PLAYWRIGHT_BASE_URL` to skip the local server and drive a deployed target:

```bash
PLAYWRIGHT_BASE_URL=https://staging.mcpjam.com npm run test:e2e -w @mcpjam/inspector
```

## The interruption check

`e2e/interrupt/` interrupts connect, a tool run, a chat turn and a project
switch while their reply is held, on the production build and the real
Inspector server. It needs no secret: the backend, the model and the MCP server
are local stand-ins, the server may only reach this machine, and the page's
other requests are refused. Sign-in (`/user_management/authenticate`) and the
page's Convex socket are answered in the browser. Ports 6296 and 6297.

```bash
npm run build -w @mcpjam/inspector
npx playwright install chromium   # once
npm run test:e2e:interrupt -w @mcpjam/inspector
```

Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to use a Chromium you already have.

| Step \ interruption | back | reload | double click | switch |
| --- | --- | --- | --- | --- |
| Connect | applies | applies | applies | to Beta |
| Run a tool | applies | applies | applies | to Beta |
| Chat | applies | applies | applies | to Beta |
| Switch project | applies | applies | applies | by Alpha's address (1) |

(1) The switcher is disabled while a project loads, so a second switch through
it cannot happen. The cell asserts that, then opens Alpha's address.

No cell is left out. `expected.json` holds what each cell ends with: the project
the interruption left on screen and whether the answer showed there
(`shownThere`), what Alpha showed on the way back (`answer`), every chat turn
the backend was handed, by project (`stored`), and the full text of each rule
the product breaks today. **A `broken` entry is a reported defect that
awaits a decision, not accepted behaviour.**

- `draft`: the Playground's unsent message is discarded, with no warning, on
  leaving the screen, reloading or switching project. In the connect cells the
  loss already happens on the way to the Connect screen.
- `destination`: the result is not on the sending project once back there. A
  tool result is lost after back, reload or a switch. A chat turn is aborted by
  the page (back, reload, switch), and the server hands the backend no reply to
  keep.
- `connection`: a reload or a switch during connect drops the request, and
  Alpha's server is not connected afterwards.
- `failed`: switching project while a tool runs makes the server answer
  `tools/execute` with HTTP 500.

The dialog rule is proven only by its planted fault: no cell opens a dialog that
belongs to a project, so it does not show that product dialogs are scoped.

The screen an interruption leaves is judged as it is, before the run goes on to
the Playground, and so is every Connect visit after it.

A chat reply's headers are sent before the model answers, so the chat cells wait
for them before interrupting, and (but for a double click) release the model only
once the server has closed its request to it. A reply released before the server
has noticed can still be saved: the cells do not cover that window.

`recordings/` holds each cell's traffic, including the reply the page got from
the real server. A run replays it and fails on a reply that differs, a request
it does not hold, or one that never came. A read (handshake, tool
list, authorization) is recorded once and may repeat; a recording that holds it
twice fails. The page's requests, model turns and tool calls are counted. The
order of different requests is not compared. Ids and clocks minted per run are ignored. Every action but the
interrupted one must succeed; that one's outcome is pinned as `reply`.
Re-record with `INTERRUPT_RECORD=1`, then review the diff.

`faults.browser.ts` plants a fault for each check and fails if it is missed.

## The local-access spec

The smoke config signs every page in by seeding the `mcpjam.local-access` key,
so `local-access.spec.ts`, which checks what a browser without that key sees,
runs under its own config instead and is skipped by `test:e2e`:

```bash
npm run test:e2e:local-access -w @mcpjam/inspector
```

It boots its own production server on `http://127.0.0.1:6284` with a fixed
token, so it needs the same build as the smoke run and never targets a deployed
URL.

## The WebMCP frame-stream spec

`webmcp-frame-stream.spec.ts` is the one spec here that does not drive the app
in a page. It opens a real in-app WebMCP session through the inspector's own
HTTP API, attaches to the binary frame WebSocket, and measures the live stream
— so it needs Playwright's Chromium present for the SERVER to launch (WebMCP
is a Chromium 151 feature; `npx playwright install chromium` provides it).

It is driven through the API rather than the UI because the `/webmcp` screen
sits behind a PostHog rollout flag a headless run cannot resolve. The pane's
own rendering and the client's transport ladder are covered by the store,
presenter and tab vitest suites instead.

It prints the numbers it measures, which is most of its value:

```text
[frame-stream] capture→arrival over 33 frames: p50 3ms, p95 17ms (frame period 100ms)
[frame-stream] resting: 24 frames, median gap 101ms
[frame-stream] driven: 53 frames, median gap 34ms
[frame-stream] settled: 19 frames, median gap 100ms
```

## Reports & artifacts

- HTML report: `mcpjam-inspector/playwright-report/index.html`
- Traces / screenshots / videos (retained on failure): `mcpjam-inspector/test-results/`

In CI these are uploaded as the `playwright-report` artifact when a run fails.

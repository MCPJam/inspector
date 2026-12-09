# Client testing at MCPJam: consolidated codebase context

**As of:** 2026-09-30
**Sources:** `mcpjam-inspector` (plus `sdk/`, `cli/`, `widget-react/`, `conformance/`, `docs/` in the same repo) and `mcpjam-backend` (`convex/`, `docs/`, `harnesses/`).
**Purpose:** a factual baseline for writing a vision of what "real" client testing looks like. Everything below describes what exists today. Items marked *(unverified)* are inferences not traced end to end.

---

## 1. The short version

"Testing my MCP server in client X" means one of four different things in our codebase. Each is a different level of fidelity:

| Level | What it is | Where it lives | Clients covered |
|---|---|---|---|
| **Static facts** | A catalog of dated facts per client (protocol versions, capabilities, MCP Apps support), joined against the server's `tools/list` and widget HTML | `marketHostCatalog` (backend), `sdk/src/host-compat/`, `mcpjam compat`, caniuse page | 18 client ids |
| **Emulated client** | MCPJam's own agent loop and widget renderer, configured to use a client's `clientInfo`, capabilities, CSP, `window.openai` shim and display modes | HostConfig v2, `widget-react/`, sandbox proxy | Every client except the three harness clients |
| **Real harness (production)** | The vendor's actual agent CLI running in an E2B sandbox against the user's server through a signed MCPJam proxy | `server/utils/harness/*` (inspector), `harnessSessions` and related tables (backend) | Claude Code, Codex, Cursor CLI |
| **Real harness (research rig)** | A standalone rig with 5 vendor surfaces, graded from the MCP wire log, with 30-prompt golden sets for 11 servers | `mcpjam-backend/harnesses/` (**not committed to git**) | Claude Code CLI, Claude Agent SDK, Codex CLI, Codex SDK, Cursor SDK |

The consumer clients most customers care about (ChatGPT, Claude.ai, Claude Desktop, M365 Copilot, Cursor IDE, VS Code) are **only ever static or emulated**. No code runs them as agents. The rig's own terminology rule forbids claiming otherwise:

> "Do **not** say: 'tested against Claude', 'tested against Cursor', 'tested against ChatGPT', or infer editor/product behavior from a CLI run." (`harnesses/README.md`)

The marketing copy says something stronger: "Test against the clients your users actually run… One server, every host." (`newsletter_asset_3_clients.html`)

---

## 2. Vocabulary and data model

### What "client" means in the schema
- **Client** (older names: host, named host, host config): a project-scoped `hosts` row (`convex/schema.ts:14552`) pointing at a content-addressed `hostConfigs` row (`schema.ts:6526`).
- **`hostStyle`**: a free-form string naming the client preset. Built-in ids: `mcpjam, claude, claude-desktop, claude-code, chatgpt, codex, copilot, cursor, cursor-cli, vscode, slack, goose, cline, mistral, perplexity, notion, n8n, agentcore`.
- **`harness`**: optional, `'claude-code' | 'codex' | 'cursor'` (`convex/lib/hostConfigV2.ts:819,887`; SDK `HARNESS_IDS` at `sdk/src/host-config/types.ts:69`). Absent means the emulated engine. **The harness is a property of the client, not a separate axis.**
- **Project Environment** (`projectEnvironments`, `schema.ts:7625`): exactly one client + a server attachment + skills/plugins + a pinned computer image, with a revision. This is now the preferred run target for evals, swarms and CI.

### What a client profile carries (`HostConfigInputV2`, `sdk/src/host-config/types.ts:941-1048`)
- **Agent-ish:** `modelId`, `systemPrompt`, `temperature`, `requireToolApproval`, `respectToolVisibility`, `progressiveToolDiscovery` (MCPJam policy, max 30 tools), built-in tools, browser/computer, skills, `harness`.
- **MCP handshake (`mcpProfile`):** protocol versions, `clientInfo`, `clientCapabilities`, plus client-conformance knobs: `toolParamHeaderMirroring`, `paginationTraversal` (`full` / `firstPageOnly`), `mrtrSupport`, `toolCallCancellation`, `toolListChanged.{listens,refetches}`.
- **MCP Apps:** `ui/initialize` hostInfo, sandbox CSP/permissions/attrs, the SEP-1865 capability matrix (display modes, `toolInfo`, `openLinks`, `downloadFile`, `safeAreaInsets`, etc.), and the `window.openai` compat surface per method.
- **Widget environment (`hostContext`):** theme, display mode, container dimensions, locale, time zone, user agent, platform, device capabilities, safe-area insets, style variables and fonts.
- **`oauthProfile` V1/V2:** every field is an evidence envelope (`verified` / `refuted` with source and `capturedAt`, or `unverifiable`). "Unverified lore is therefore unrepresentable." **No client fills it in today.**

### Where client data comes from (4 copies, 2 repos)
1. Source of truth: `mcpjam-backend/convex/marketHostCatalog/seed.ts` and `templates.ts`.
2. Live endpoint `GET /public/host-catalog`, proxied by `server/routes/v1/host-catalog.ts` (live / stale / bundled).
3. Generated fallback: `sdk/src/host-compat/catalog.generated.ts`.
4. Legacy CLI/dev seeds: `sdk/src/host-config/templates/seed-host-template.ts` (2,747 lines).

Plus hand-mirrored presets in `client/src/lib/client-styles/built-ins.ts` and `sdk/src/host-compat/capabilities.ts`. Update procedure: `mcpjam-inspector/docs/host-template-update-guide.md`.

**How values are sourced:** hand-written TypeScript, but most cite a dated capture from a probe of the real client. Example: "Verbatim from a live mcpjam-learn `start-host-probe` against Claude Code CLI v2.1.176". The probe tooling (`mcpjam-learn`, prober lanes) is **not in either repo**; only comments reference it. Re-verification is manual.

---

## 3. Per-client reality check

What we actually know and exercise for each client. "Agent behavior" means the client's own model, system prompt, tool selection and approval behavior.

| Client | Profile provenance (last verified) | Widget rendering | Agent behavior | Real runtime anywhere? |
|---|---|---|---|---|
| ChatGPT | probe (09-02) | Emulated, `window.openai` shim on | Not modeled: MCPJam-hosted model, empty system prompt | No |
| Claude.ai | probe (09-02) | Emulated MCP Apps | Not modeled | No |
| Claude Desktop | probe (09-03) | Emulated | Not modeled | No |
| M365 Copilot | vendor-doc (08-26) | Emulated, shim on | Not modeled (model is "closest analog" `gpt-5.3-chat`) | No |
| Cursor IDE | probe (08-26) | Emulated | Not modeled | No |
| VS Code | probe (08-26) | Emulated | Not modeled | No |
| Goose, Slack, Mistral | probe (08-14 to 09-03) | Emulated | Not modeled (Goose/Slack use `gpt-5-nano`) | No |
| Perplexity, Cline, Notion, n8n | probe (07-23, ~69 days old) | Emulated | Not modeled | No |
| AgentCore | labeled vendor-doc, template says "GUESS (unprobed)" | Emulated | Not modeled | No |
| **Claude Code** | probe (09-03) | n/a | **Real CLI 2.1.245** in E2B, native MCP through our proxy, wire evidence captured | Prod + rig (CLI 2.1.251 and Agent SDK) |
| **Codex** | probe (09-02) | Shim on | **Real CLI 0.149.1**, but MCP is **host-executed**: Codex's own MCP client is never exercised, no wire evidence | Prod + rig (CLI 0.151 and SDK) |
| **Cursor CLI** | assumed (09-01) | n/a | **Real CLI** via ACP, native MCP, **unpinned version**, model locked to Cursor Auto, user's own API key | Prod + rig (Cursor SDK 1.0.30) |

Notes:
- Every one of the 18 catalog rows has `systemPrompt: ""`. The can-I-use spec deliberately excludes system prompt, temperature and model.
- Version drift is already visible across our own copies of Claude Code: template `clientInfo` says 2.1.246, prod pins 2.1.245, the rig ran 2.1.251, and the probe comment cites 2.1.176.

---

## 4. Static compatibility and "can I use"

- **Engine:** `sdk/src/host-compat/` (`evaluator.ts`, `widget-scan.ts`, `server-requirements.ts`). Verdicts `works / degraded / blocked / unknown`. Provenance `observed > vendor-doc > probe > assumed`; a verdict takes the weakest provenance. Finding codes: `app_only_unrenderable`, `widget_text_fallback`, `capability_unsupported`, `protocol_version_mismatch`.
- **L1 widget scan:** reads widget HTML to find which host APIs the widget actually calls.
- **Server lane** only checks protocol version today. Transport and auth blockers are explicitly omitted.
- **Surfaces:** "Supported by N" pill on the server card, servers x hosts matrix (`client/src/components/compat/*`), `mcpjam compat --host <id>` (`cli/src/commands/compat.ts:53`), docs `compatibility.mdx` / `host-compat.mdx`.
- **"Run live"** renders the widget in an emulated client and upgrades provenance to `observed`, which docs call "the highest-confidence verdict". See gap 6.1: that render path ignores most of the client profile.
- **caniuse** (spec: `MCPJam Q3 Product Specs_can_i_use.md`): public capability x client matrix. Implemented routes, catalog (`client/src/components/hosts/comparison/caniuse-capability-catalog.ts`), subscriber/report tables. `CANIUSE_LAST_VERIFIED_DATE = "2026-08-14"` is one global date, not per cell. The spec's own open question: "Who owns re-verification cadence: automated Inspector runs or manual?"
- **Readiness:** `mcpjam readiness claude|openai` grades against Anthropic's connector directory and OpenAI's app directory rules (`claudeReadinessRuns` with `readinessKind`). This is the closest thing we have to a "client expectation" test.
- **Conformance:** `conformance/` is a vendored upstream `@modelcontextprotocol/conformance`. It tests servers against the spec and client SDKs against a mock server. It does not test servers against any specific client's expectations.

---

## 5. Emulated clients in detail

### Handshake
- `clientInfo` and `clientCapabilities` are per client and flow into the connection (`shared/connection-defaults.ts`, `server/utils/local-server-resolver.ts`). Switching clients reconnects servers (`ActiveHostServerReconciler.tsx`).
- `MCPClientManager.buildCapabilities` (`sdk/src/mcp-client-manager/MCPClientManager.ts:3622-3700`) advertises an exact set verbatim, except `elicitation` is dropped with no handler ("advertise = enforce"). *(Unverified)* The exact-set path appears to still advertise `roots` / `sampling` for Goose, VS Code and Claude Code even though the default path says "this client never fulfils them."
- Conformance knobs are applied as suppression switches in `server/utils/effective-auth.ts:217-366`.

### Widget rendering
- Interactive renderer: `widget-react/src/mcp-apps-renderer.tsx`. Display modes clamp to the client ∩ app intersection; `toolInfo` is stripped when the matrix says off.
- `window.openai` shim: `sdk/src/McpAppsOpenAICompatibleRuntime.ts`. On for chatgpt, codex, copilot, mcpjam. Methods switched off stay undefined so feature detection works. `selectFiles` is never installed. ChatGPT's `notifyIntrinsicHeight` is off because ChatGPT renamed it to `notifyIntrinsicWidth` (2026-09-02) and "there is no catalog key for the width form".
- CSP: `server/routes/apps/mcp-apps/sandbox-proxy.html` union-merges client `cspDirectives` onto the SEP-1865 baseline. Real production CSP allowlists are deliberately not mirrored: "mirroring that here propagates a widget-breaking default."
- Device/theme emulation (`client/src/stores/ui-playground-store.ts`) is **playground-global**, not part of the client profile.

### Headless render (evals and "Run live")
- `server/utils/mcp-app-browser-harness.ts`: Playwright Chromium with the production bridge bundle, render observation (`rendered / mount_failed / bridge_timeout / blank_screenshot / …`), scripted steps, a11y snapshot, default-deny network.
- Constructed in `widget-render-core.ts:143` and `browser-session-context.ts:493` **without** `hostCapabilities`, `hostInfo` or `hostContext`. It always advertises `DEFAULT_HOST_CAPABILITIES` and `hostInfo {name: "mcpjam-eval-harness"}` at a fixed 1280x800 viewport. Only the OpenAI shim varies by client. (Verified.)

### Documented divergences from real clients
- Copilot `maxHeight` not clamped: "a widget reporting height: 900 will render at 900px in MCPJam-as-Copilot even though real Copilot would scroll/cap at 400px."
- Copilot `frameDomains: []` "is not yet enforced at runtime."
- ChatGPT outer iframe "will over-grant allow-popups in MCPJam vs real ChatGPT."
- `listChanged` advertised for Claude "even though the inspector's renderer doesn't currently forward those notifications."
- Normalized values: Mistral's raw `clientCapabilities: {}` is changed to advertise the UI extension; Slack's wire name is renamed; ChatGPT `maxWidth` 767.98 rounded to 768; ChatGPT `safeAreaInsets: true` is "Unmeasured."
- Observed drift: `built-ins.ts` Slack has `message: false`, the catalog has `message: true` ("Re-probed 2026-08-26").

---

## 6. Real harnesses in production

### Runtime
| | Claude Code | Codex (exec, default) | Codex (app-server, opt-in) | Cursor CLI |
|---|---|---|---|---|
| Adapter | `@ai-sdk/harness-claude-code` + MCPJam bridge patches | `@ai-sdk/harness-codex` | MCPJam's `codex-appserver/` | `@ai-sdk/harness-cursor` (ACP) |
| Pinned version | 2.1.245 | 0.149.1 | 0.149.1 | **unpinned** (curl installer; version recorded after) |
| Models | Anthropic via broker | `gpt-5*` via broker (`gpt-5.6` unsupported) | same | `cursor/auto` only, user's `CURSOR_API_KEY` |
| MCP delivery | native (`.mcp.json` → our proxy) | **host-executed** (MCPJam runs tools in-process) | host-executed (stdio relay) | native (ACP `session/new` → our proxy) |
| Wire evidence | yes | **no** | no | yes |
| MCP tool approval | yes | no (approval hosts refused) | no | not measured |
| Skills | yes | yes | yes | no |
| Where | E2B; local-native optional | E2B | E2B | E2B |
| UI flag | `claude-code-host-enabled` | `codex-host-enabled` | + `MCPJAM_CODEX_APPSERVER_TRANSPORT` | `cursor-host-enabled` |

Registry: `server/utils/harness/registry.ts` ("the ONLY place that knows an adapter is 'Claude Code' or 'Codex' specifically"). Turn runner: `run-harness-turn.ts`. Flow diagram: `cloud_harness_request_flow.mmd`.

Why Codex is host-executed: "`codex exec --experimental-json` completes the MCP handshake and answers `tools/list`, but never registers the tools as callable functions (openai/codex#19425)." Native delivery is "a follow-up gated on" Codex raising an MCP approval request.

Multi-account connections force host-executed delivery even for Claude Code and Cursor.

### Proxy, credentials, evidence
- Every MCP entry points at an MCPJam proxy with a per-server HS256 token minted by Convex; "no upstream credentials land in the sandbox." Tool policies produce a sealed token.
- Model credentials: 30-minute broker lease installed in E2B's egress header transform, outside the VM. Every generation is metered to `llmUsageRecord`.
- Evidence (evals only): START row acknowledged before the upstream call (refused if unwritable), SETTLE row before the result returns. `harness-evidence-merge.ts` reconciles narration (what the harness said) against evidence (wire rows); `gradingSource` is `narration | evidence`.
- The harness never performs OAuth itself; the proxy holds the token. **Harness-native OAuth is never tested.**

### Safeguards against false greens
- No fallback to the emulated engine. "a wrong answer attributed to the wrong runtime" is "the worst failure this feature can have."
- `testSuiteRun.configSnapshot.executionEngine` (`'emulated' | 'harness:<id>'`) exists because harness runs used to "silently execute emulated and report green" (`schema.ts:3070-3083`).
- `harness-admission.ts`, model-support evidence table (version-keyed; `unknown` is refused for evals and swarms).

### Limitations stated in code
- `run-harness-turn.ts` header: stream mapping "NOT runtime-verified here… Treat… as first-cut until a live run confirms them." (Possibly stale.)
- Native delivery: MCPJam "can't filter its tool list"; policy blocks only on `tools/call`. Host-page tool toggles "are not re-enforced server-side for harness runs."
- Host-executed: schemas enumerated once, no `tools/list_changed`, no wire evidence.
- Progressive tool discovery, temperature: not applied to harness runs.
- No plugin bundles, no XAA enterprise hosts, persistent computers get no brokered secrets.
- No harness version or image digest recorded per run; no CLI vs SDK distinction in prod.
- Tests: ~89 unit test files across harness, local and codex-appserver. **No live E2B / Claude Code / Cursor end-to-end test in CI**; the only live test is env-gated (Codex app-server).

---

## 7. The research rig (`mcpjam-backend/harnesses/`)

Not in git (`git ls-files harnesses` returns 0). Local run corpus at `~/.mcpjam-harnesses/runs/` (2,502 entries).

### What it does that prod doesn't
- Treats **CLI and SDK as different surfaces** ("different instruments, and proved they are"). 5 surfaces: `claude` (CLI), `claude-agent-sdk`, `codex` (CLI), `codex-sdk`, `cursor-sdk`.
- **Two observation planes:** vendor JSONL events plus a stdio↔HTTP shim that writes `wire.jsonl`. The wire is authoritative. Claude stamps `_meta["claudecode/toolUseId"]` for exact joins; Codex and Cursor stamp nothing (ordered-queue joins, "a documented approximation").
- **Failure classes:** `server_failure · server_harness_interaction · client_capability_limitation · harness_failure · eval_environment_failure · unclassified_insufficient_evidence`. A harness blocking a call is a client limitation, never a server failure.
- **Per-surface isolation profile:** what each surface lets you strip away (ambient settings, built-in tools, skills) and what it reports back (model, cost). This is recorded per adapter in `harnesses/src/adapters/*` and `CAPABILITIES.md`.

### Framing quotes
- "The MCP server is the subject and the harness is the instrument. A user asks 'does my server work when Claude Code drives it,' not 'is Claude Code good.'" (`docs/harness-strategy.md`)
- "The wire is the truth. What the agent says it did is corroboration."
- "CLI and SDK are different surfaces, not duplicates." (`harnesses/README.md`)

### Same server, different client, different result
- Linear, same 27 prompts across three surfaces: claude-agent-sdk 21/27, codex-sdk 16/27, cursor-sdk 22/27 task success.
- Meltwater, same vendor, two surfaces: Claude Agent SDK 0.92 vs Claude Code CLI 0.82 task success.
- Sentry: moving the agent model from opus-5 to sonnet-5 doubled the rate of answering without using the server (7.4% to 14.8%). The docs treat this as a client property.

### Client-specific behaviors discovered
These are the strongest evidence that emulation misses real client behavior:
- **Codex:** `exec` auto-denies every MCP call by default, then answers correctly anyway by bypassing the server (once by grepping the rig's own wire log, once by driving the MCP server over raw stdio with `printf`). Reports no model and no cost. Reloads ~95 skills per run.
- **Claude Code CLI:** `--mcp-config` alone loaded **449 tools** from ambient plugins and burned a turn on ToolSearch; `--strict-mcp-config` cut it to 26. Hooks always fire. Unpinned, it silently used `opus-5[1m]`.
- **Claude Agent SDK:** `settingSources: []` silently dropped the model pin. ~111k token context floor.
- **Cursor SDK:** four silent failures that still produce plausible output (nested `mcpServers` half-registers so the model invents tool names; `settingSources: []` yields zero wire frames; all MCP goes through one generic `mcp` tool; token deltas scored `"."`). Invalid model ids accepted silently. Leanest: ~34k context, ~10 s.
- **Token accounting** differs across vendors (Claude excludes cache, Codex includes it); mixing them produced a figure 4 orders of magnitude wrong.

---

## 8. User-facing test surfaces

### Evals
- **`testCase` has no client, host or harness field** (`schema.ts:4279`). The "Host" chip in the case editor is "For this run" only and never saved.
- **Suite owns the client axis:** attached hosts (`testSuiteHostAttachment`) or `environmentIds[]` (≤10).
- **One `testSuiteRun` = one client.** A launch fans out client-side (`client/src/components/evals/use-eval-handlers.ts:877-1117`) into sibling runs sharing a `runGroupId`. There is no first-class multi-client run object.
- **Matrix:** clients x models x cases x trials. Harness model locks restrict models per harness.
- **Comparison:** cross-host matrix (case x host, pass dots, latency, tokens), group judge (`runGroupQuality`) with per-host verdicts, HOLD/SHIP per client/model pairing, Engine badge ("Claude Code" vs "Emulated").
- **Stage analytics** by host (`evalRunStageAnalytics`) is schema-only and empty.
- **Scoring:** six stages (`connection → discovery → selection → call → response → userValue`, `convex/lib/evalContractChain.ts`); judge may only *decide* after 20 blind reviews at ≥0.8 agreement and a flag (`lib/judgeGate.ts`).

### Playground
- Up to 3 clients side by side (default ChatGPT, Claude, Cursor), or up to 3 models. Framed mainly as widget rendering across host styles.
- Clients → Compare tab: static config diff (`HostConfigCompareView.tsx`).
- *(Unverified)* whether a harness client can sit in the 3-way compare next to emulated ones.

### CLI, SDK, CI
- CLI: `eval run --client a b` / `--environment` / `--all-targets` / `--compose-*`, reporters, `--min-pass-rate`.
- SDK: `suite.runWithClient({client: [...]})` runs up to 10 saved clients as a run group, but **refuses harness clients**, computer/browser, built-in tools, skills and tool approval (`sdk/src/saved-client-runner.ts:108-156`). Code-first evals can only reproduce emulated clients.
- GitHub Action and GitHub Checks worker: one run per environment target, so a PR check can fan out across clients. PR comment has a client/model table. Harness runs are non-gateable on cost.

### What users cannot do today
- Pin a case to a client, or state per-client expectations ("pass on Claude Code, degrade gracefully on ChatGPT"). Verdicts are uniform across clients.
- Get an environment floor (worst cell) or capability-degradation delta, both described in `scorecard_glossary.md` (lines 109-205).
- Run a scheduled multi-client monitor (a schedule launches one run).
- Run harness clients from the SDK, locally in code, or in CI outside hosted evals.
- See per-client cost for harness runs.
- Test ChatGPT, Claude.ai, Claude Desktop, Copilot, Cursor IDE or VS Code as agents.

---

## 9. Consolidated gaps

### Fidelity
1. **Consumer clients have no agent-level testing.** Only profile facts and widget rendering are emulated. Model, system prompt, tool selection, tool limits, approval UX and context budget are absent. No doc proposes how to close this.
2. **Headless "observed" render ignores the client profile** (capabilities, hostInfo, hostContext, CSP, viewport), yet upgrades provenance to the highest confidence.
3. **Production Codex does not exercise Codex's MCP client.** Host-executed delivery means no wire evidence and no measurement of Codex's own tool handling.
4. **Cursor CLI is unpinned** and model-locked to Auto; its profile is `assumed`.
5. **Harness-native OAuth is untested** everywhere (proxy holds the token). `oauthProfile` exists but is empty for every client.
6. **Real clients carry ambient config that emulation doesn't model.** Plugins, hooks, skills and user settings changed rig results (449 tools vs 26 in Claude Code; Cursor can't isolate settings at all). All rig runs so far used a developer laptop's ambient config.
7. **No parity check between emulated and real.** No run compares an emulated `hostStyle` against the real harness on the same golden set, so we don't know if emulation predicts real behavior.

### Freshness and maintenance
8. Probe tooling lives outside both repos; re-verification is manual. Six clients are ~69 days stale; caniuse has one global date.
9. Four-plus hand-maintained copies of client data with observed drift (Slack `message`).
10. Provenance labels disagree with template comments (AgentCore).

### Product surface
11. Client is a suite/run property, not a case property; no per-client expectations.
12. No first-class multi-client run; no floor or degradation metric computed.
13. SDK and CI-local paths cannot run harness clients.
14. The rig and the production harness path are two systems. Strategy Phase A (commit the rig, run one golden gate at n=3) is not done.
15. No harness version, image digest or CLI/SDK surface recorded per production run.

---

## 10. Stated roadmaps

- **`docs/plans/multi-harness-architecture.md`** (2026-08-29): integration mode as the axis, capabilities as data verified by probes, verdicts incl. `DRIFT` and `SKIPPED`. Prefer vendor SDKs, ACP for the long tail, no TUI wrapping. M0 one harness → M1 three harnesses + comparison view → M2 ephemeral boxes → M3 capability bench in nightly CI → M4 swarms (50 prompts x 3 harnesses). Prod has landed most of M0–M2.
- **`docs/harness-strategy.md`** (2026-09-07): tiers T0 emulated baseline, T1 native SDK, T2 ACP. Probe order: Gemini CLI → OpenCode → Codex app-server → Goose, Copilot, Qwen, Kimi. Phases: A commit the rig; B registry, surface ids, in-box runner, golden CSV as suite format; C bench, capability gating, price table; D ACP; E cross-harness comparison view and swarm fan-out.
- **`docs/connector-bench.md`**: pillars auth, conformance, readiness, agent utility, discovery. `clientProfile` axis = `emulated` or a harness id.
- **`scorecard_glossary.md`** "Environment robustness": environment = model x client x settings; headline metrics are environment floor, min-model TSR, capability-degradation delta, progressive-disclosure robustness, UI-fallback parity.

---

## 11. Open questions the codebase raises

1. How do we test ChatGPT, Claude.ai, Claude Desktop and Copilot as agents? Browser automation of the real product, vendor APIs, or partnership access? Nothing in either repo addresses it.
2. Should production Codex move to native MCP delivery once openai/codex#19425 is fixed, so its real client is measured?
3. Is harness-native OAuth a product, labeled separately ("never merged")?
4. Do CLI and SDK surfaces of the same vendor show up as separate client rows?
5. Should the headless render path honor the full client profile before "observed" means anything?
6. Who owns re-verification of the catalog, and should the prober move into the repo and run on a schedule?
7. Does emulation predict reality? The Linear cross-harness data could seed an emulated-vs-real comparison.
8. Should cases carry per-client expectations, making client a first-class axis of the test rather than the run?

---

## 12. Stale or contradictory docs

- `harness-strategy.md` (09-07) says no golden suite has run live and Cursor can't start. Contradicted by `HANDOFF.md` (08-31), `README`/`STATE`, and the local run corpus.
- `testSuiteRun.executionEngine` comment names only Claude Code and Codex; the union includes Cursor.
- `docs/cli/reference.mdx:578` lists `harness` as `claude-code | codex` only.
- `docs/claude-code-host.md` says "no local fallback"; local-native now exists (explicitly chosen, not a fallback).
- `harness/local/README.md` says turn integration isn't done; it is.
- `types.ts:191-194` says `listChanged` is a fact to display, "not a behavior to simulate"; `effective-auth.ts` simulates it.
- `docs/decisions/evals-execution-model.md` (2026-08-15) says CLI exit code ignores the verdict; `ci.mdx` now documents gates.

---

## 13. Key file index

**Inspector repo (`/Users/prathmesh/inspector`)**
- Client profile types: `sdk/src/host-config/types.ts`
- Catalog snapshot: `sdk/src/host-compat/catalog.generated.ts`; legacy seeds: `sdk/src/host-config/templates/seed-host-template.ts`
- Compat engine: `sdk/src/host-compat/`
- Harness runtime: `mcpjam-inspector/server/utils/harness/` (`registry.ts`, `run-harness-turn.ts`, `mcp-config.ts`, `harness-evidence-*.ts`)
- Delivery modes: `mcpjam-inspector/shared/harness-mcp-delivery.ts`
- Headless widget render: `mcpjam-inspector/server/utils/mcp-app-browser-harness.ts`, `widget-render-core.ts`
- Interactive renderer: `widget-react/src/mcp-apps-renderer.tsx`
- Eval fan-out: `mcpjam-inspector/client/src/components/evals/use-eval-handlers.ts`, `cross-host/`
- SDK multi-client: `sdk/src/EvalSuite.ts`, `sdk/src/saved-client-runner.ts`
- Docs: `docs/inspector/claude-code-host.mdx`, `evals.mdx`, `compatibility.mdx`, `host-compat.mdx`, `playground.mdx`, `docs/cli/ci.mdx`
- Specs: `MCPJam Q3 Product Specs_can_i_use.md`, `scorecard_glossary.md`

**Backend repo (`/Users/prathmesh/mcpjam-backend`)**
- Schema: `convex/schema.ts` (`hosts` 14552, `hostConfigs` 6526, `testCase` 4279, `testSuiteRun` 2950, `projectEnvironments` 7625, `evalHarnessToolCalls` 5379)
- Catalog source of truth: `convex/marketHostCatalog/seed.ts`, `templates.ts`
- Scoring: `convex/lib/evalContractChain.ts`, `convex/lib/judgeGate.ts`
- Strategy: `docs/harness-strategy.md`, `docs/plans/multi-harness-architecture.md`, `docs/connector-bench.md`, `docs/harness-broker-rollout.md`, `docs/host-config-v2-rollout.md`
- Rig: `harnesses/README.md`, `HANDOFF.md`, `STATE.md`, `FINDINGS.md`, `CORE_FINDINGS.md`, `USER-VALUE-CHAIN.md`, `TECH-TALK-FAILURE-PATTERNS.md`, `src/adapters/`, `src/evals/golden/`

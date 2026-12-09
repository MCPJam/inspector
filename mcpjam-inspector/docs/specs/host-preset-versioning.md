# Automatically fetch host capabilities from real AI clients

**One line:** Build an automated pipeline that periodically probes the major AI clients (Claude, ChatGPT, Cursor, Copilot), captures their live MCP capabilities, and proposes updates to our host presets, replacing the manual DevTools capture we do today.

---

## Summary

A **host preset** is our recorded description of how a host behaves: its identity (`clientInfo`, `hostInfo`), the capabilities it advertises, its display context, and its security policy (CSP, iframe sandbox attributes). The Inspector uses presets so a developer can test a widget "as Claude" without installing Claude.

Today these values are captured by hand. An engineer opens the host in a browser, reads `initialize` / `ui/initialize` off the JSON-RPC logger, copies the response CSP header and iframe `sandbox=` / `allow=` attributes out of DevTools, and pastes them into [built-ins.ts](../../client/src/lib/client-styles/built-ins.ts) and [client-templates.ts](../../client/src/lib/client-templates.ts). This is slow, error-prone, and goes stale the moment a vendor ships a change.

This feature automates that capture. On a schedule, the pipeline:

1. Connects each client to a test MCP server and records what it advertises.
2. Captures `initialize`, `ui/initialize`, `hostContext`, the response CSP header, and the iframe sandbox/allow attributes.
3. Normalizes the raw capture into the typed preset shape.
4. Diffs it against the committed presets and opens a pull request when something changed.

A maintainer still reviews and merges. The manual capture work goes away, and presets stay current on their own.

A supporting guardrail (covered last): when a fresh capture updates a preset, host configs developers have already saved must not change automatically. They get an "update available" notice and apply it themselves.

---

## Problem

Every preset value is hand-captured and drifts over time.

- Claude's and ChatGPT's CSP directives were captured manually on **2026-05-18**. If either vendor changes its CSP, our preset is silently wrong until someone notices and re-captures, typically weeks later.
- **Copilot's `clientInfo` and `hostInfo` are marked as guesses** in the code today, because there was no practical way to probe them.

A stale preset means a developer tests against a host that no longer matches production. The widget passes in the Inspector and fails in the real host, the exact failure the Inspector exists to catch.

---

## Audience

**MCP Server Developers** testing widgets against host presets. They need presets that track real hosts and refresh automatically, rather than depending on someone remembering to re-probe.

---

## What we're building

The core is a **capture pipeline** in a separate private repo. A small **safety net** lives in the open-source Inspector.

**Core: capture pipeline (private repo)**

1. **Capture.** A headless browser session (Browserbase / Browser-use) connects each client to a test MCP server and records `initialize`, `ui/initialize`, `hostContext`, the response CSP header, and the iframe `sandbox=` / `allow=` attributes. Output: structured JSON fixtures tagged with capture date and client version.
2. **Normalize.** Convert each raw capture into the typed preset shape (`HostStyleDefinition` / `HostTemplate`), applying the existing rules: drop the baseline `allow-scripts` / `allow-same-origin` sandbox attrs, intersect `allow=` with advertised `hostCapabilities`, keep CSP `mode: "declared"`.
3. **Diff + propose.** Compare normalized values against the committed presets and open one data-only PR per host that drifted, with the before/after diff in the description.
4. **Schedule.** Run the pipeline on a cron (e.g. weekly) so drift is surfaced automatically rather than on demand.

**Safety net (open-source Inspector)**

5. **Stamp + notify.** Record the preset version and capture date on each saved config; show an "update available" badge and a field-level diff when a newer preset lands.
6. **Gate updates.** An explicit "Update" action that preserves the developer's edited fields, plus a per-config auto-update toggle that defaults to **off**.

---

## Behavior / requirements

- The pipeline **captures** `initialize`, `ui/initialize`, CSP, and sandbox attrs per host into dated, structured fixtures.
- Normalize **emits valid preset values**: baseline sandbox attrs removed, `allow=` intersected with advertised capabilities, CSP `mode: "declared"`.
- When a host is unreachable or auth fails, the pipeline **skips it and reports it by name**. It never writes partial or invented values.
- Any field that can't be probed is **marked `unprobed`**, never blanked or guessed.
- A drifted host **opens exactly one PR** with a readable diff; an unchanged host opens **none**.
- The pipeline **runs on a schedule** with no manual trigger.
- With the safety toggle **off (default)**, a fresh preset **never mutates** an existing saved config.
- The open-source repo contains **no probe code and no credentials**, only preset data and the notify/gate UI.

---

## Repository boundary

The dependency points one direction: the private pipeline writes data **into** the open-source repo. Open source never imports from the private repo.

| Open-source Inspector | Private probe repo |
|---|---|
| Preset values + version/date stamps | Headless browser automation (Browserbase / Browser-use) |
| Stamp + notify + update UI | Vendor credentials, stored sessions, paid accounts |
| (no secrets, runs offline) | Capture, normalize, diff, open-PR bot + cron |

**Why credentials and probe code stay private:** the pipeline authenticates against real vendor accounts. Those credentials, sessions, and the site-driving automation can't live in a public repo.

**Why the Inspector stays self-contained:** open source receives finished presets as committed data. There's no runtime call to a private "preset server," so the Inspector still works offline and clone-and-run.

---

## Out of scope

- Auto-merging the pipeline's PRs. A maintainer reviews and merges.
- A live preset server the Inspector queries at runtime (breaks the offline / self-contained guarantee).
- Probing Codex. It's a CLI with no browser surface; separate effort.
- Inventing values when a probe is blocked. Mark `unprobed` instead.
- Changing the renderer to honor newly probed capabilities.

---

## Open questions

1. **Auth:** stored Browserbase sessions or fresh login per run? Several clients need paid accounts, and Copilot may sit behind enterprise SSO.
2. **v1 coverage:** start with Claude + ChatGPT only (both pure web, same `oaiusercontent.com` / `claude.ai` iframe pattern) and add Cursor / Copilot once the loop is proven?

---

## User stories (map to the issues)

**Core: capture pipeline (private repo)**

1. **Capture probes for Claude + ChatGPT.** Connect each client to a test server; record `initialize` / `ui/initialize` / CSP / sandbox attrs into dated JSON fixtures.
2. **Normalize captures into preset shape.** Map raw fixtures to `HostStyleDefinition` / `HostTemplate` values with the normalization rules applied.
3. **Diff + open data-only PR.** Compare normalized values to committed presets; one PR per drifted host.
4. **Schedule the run.** Cron-trigger the pipeline so it fetches without a manual kick.

**Safety net (open-source Inspector)**

5. **Stamp provenance + show "update available".** Record version/date on configs; render badge + field-level diff.
6. **Gate updates.** Explicit apply that preserves user edits; auto-update toggle defaulting off.

---

## Glossary

- **Host preset / template:** the typed description of how a host behaves (identity, capabilities, security policy). Lives in [built-ins.ts](../../client/src/lib/client-styles/built-ins.ts) and [client-templates.ts](../../client/src/lib/client-templates.ts).
- **Host config:** a developer's editable instance of a preset, used for testing.
- **Probe / capture:** reading a host's live settings. Manual via DevTools today; automated by this pipeline.
- **`initialize` / `ui/initialize`:** the MCP handshakes where a client reports its identity and advertised capabilities.
- **CSP / sandbox attrs:** the host's security policy for what a widget may do. The fields that drift most often.
- **Normalize:** translate a raw capture into the typed preset shape (the step that makes a capture a valid preset).
- **Drift:** the real host changed and the committed preset hasn't caught up.
- **`unprobed`:** explicit marker for a field the pipeline couldn't read, so a guess is never shipped.

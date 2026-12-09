# Apps conformance suite (sdk/src/apps-conformance)

Validates MCP Apps (SEP-1865) metadata and UI resources. Two categories (`tools`, `resources`), seven check IDs, all equally weighted — no per-check severity anywhere. Status is `passed | failed | skipped` with `skipReason: "not-applicable" | "could-not-run"`; per-check `warnings[]` is the only advisory channel.

## Detection rules

- A tool is a "UI tool" if `_meta.ui.resourceUri` (preferred, SEP-1865) or `_meta["ui/resourceUri"]` (deprecated flat form) is a string. Nested wins; `usesLegacyField` set when only flat exists.
- A listed resource is a "UI resource" if `uri.startsWith("ui://")` or `mimeType === "text/html;profile=mcp-app"`.

## The seven checks

| ID | Category | Fails when | Skips when |
|---|---|---|---|
| `ui-tools-present` | tools | `tools/list` threw, or zero UI tools discovered | never |
| `ui-tool-metadata-valid` | tools | nested and flat `resourceUri` both present but different; `resourceUri` not `ui://`; `_meta.ui.visibility` present but not a non-empty array of only `"model"`/`"app"` | `could-not-run` if `tools/list` threw; `not-applicable` if no UI tools. Warnings: deprecated flat field, name length ∉ [1,128], name not matching `/^[A-Za-z0-9_\-.]+$/`, duplicate UI tool name |
| `ui-tool-input-schema-valid` | tools | any UI tool's `inputSchema` is missing or not a plain object | same skip pair |
| `ui-listed-resources-valid` | resources | `resources/list` threw, or a listed UI resource's uri isn't `ui://` / mimeType ≠ `text/html;profile=mcp-app` | `not-applicable` if no listed UI resources |
| `ui-resources-readable` | resources | any `resources/read` of a tool-referenced or listed `ui://` URI threw | `not-applicable` if no UI resources discovered |
| `ui-resource-contents-valid` | resources | `contents.length !== 1`; uri mismatch with request; wrong mimeType; not exactly one of `text`/`blob`; empty decoded HTML; HTML doesn't look like a document (`<!doctype html` prefix or `<html` substring) | `not-applicable` if zero reads succeeded |
| `ui-resource-meta-valid` | resources | `_meta`/`_meta.ui` not objects; `csp` not an object or its `connectDomains`/`resourceDomains`/`frameDomains`/`baseUriDomains` not arrays of non-empty strings; `permissions` keys outside `{camera, microphone, geolocation, clipboardWrite}` or values not objects; `domain` present but empty; `prefersBorder` present but not boolean | `not-applicable` if zero reads succeeded |

Note: `ui-resource-meta-valid` is the suite's entire CSP/sandbox surface and it is **shape-only** — CSP domain values are never parsed as URLs/origins, no wildcard or scheme validation.

## What the runner does

One ephemeral connection (serverId `__apps_conformance__`) → `listTools` + `listResources` (errors captured, not thrown) → derive UI tools and listed UI resources → union of tool-referenced and listed `ui://` URIs → parallel `resources/read` (only when a read-dependent check is selected) → run selected checks in fixed order → `decideConformanceOutcome`. Connection failure short-circuits: first selected check fails with the connection error, rest skip as `could-not-run`.

Suite (`suite.ts`): sequential runs with `{...target, ...defaults, ...run}` merged; suite `passed = every result passed`.

## What the apps suite does NOT check (negative space for the rubric)

- No `ui/*` JSON-RPC method behavior: `ui/initialize`, `ui/message`, `ui/open-link`, `ui/request-display-mode`, `ui/notifications/*` are implemented in the runtime/host bridge but never exercised in conformance. This matters for the policy checklist's "Allowed link URIs" criterion (`ui/open-link`).
- No iframe `sandbox`/`allow` attribute checks (that logic lives in `sandbox-policy.ts` / `widget-helpers.ts`, outside conformance).
- No actual CSP header emission, no resource templates, no tool-call round trip, no `preferredSize`.
- Visibility validated only on the nested form — a server using deprecated flat `ui/resourceUri` gets no visibility validation.

## 2026-07-28 protocol story

`runner-2026.integration.test.ts` is a regression gate, not a differential test: a run pinned to `2026-07-28` must produce only passed/skipped checks, and legacy vs modern runs against identical fixtures must yield identical per-ID statuses. MCP Apps metadata rides `_meta`, which the 2026 `ToolSchema` preserves, so no SDK change was needed. The fixture includes a deprecated-flat tool, so a passing modern run still carries the deprecation warning (score capped at 99).

## Output and scoring

Result: `passed` (true only when `outcome === "passed"`), `outcome` (`passed | failed | incomplete`), `incompleteReason?`, `target`, `checks[]`, `summary`, `durationMs`, `categorySummary` per category `{total, passed, failed, skipped, couldNotRun}`, `discovery` (`toolCount`, `uiToolCount`, `listedResourceCount`, `listedUiResourceCount`, `checkedUiResourceCount`), `protocolVersion?`.

Scoring via shared `conformance-score.ts` (95 MUST / 5 advice; see 05-protocol-conformance.md). Apps warnings all count at the weakest `may` tier (−1 each, capped 5) because they're untyped free strings.

CLI: `mcpjam apps conformance` / `apps conformance-suite`, flags `--category`, `--check-id`, `--protocol-version`, `--reporter json-summary|junit-xml`. Exit codes 0 passed / 1 failed / 3 incomplete (2 usage); score goes to stderr and never affects exit codes.

## Gaps and issues found

1. **Asymmetric "no feature" semantics vs tasks**: tasks treats "no tasks wire" as not-applicable (run passes); apps treats "no UI tools" as a hard `ui-tools-present` failure — pointing `mcpjam apps conformance` at an ordinary MCP server yields `failed`, exit 1, score ≤ 94. Pooling suites across 1900 connectors without gating on "does this connector declare UI at all" would skew everything.
2. **Stale suite-test fixtures**: `tests/apps-conformance/suite.test.ts` builds results with no `outcome` field and `categorySummary` missing `couldNotRun`; `tsconfig.json` excludes `tests` so typecheck never catches it — the suite tests never exercise the outcome vocabulary.
3. **`MCPAppsConformanceSuiteResult` has no `outcome`/`incompleteReason`** — only `passed`. An all-incomplete apps suite is type-indistinguishable from a failed one.
4. **Dead branch**: `decodeHtmlPayload` uses `Buffer.from(blob, "base64")` which never throws, so the "blob could not be decoded" violation is unreachable.
5. **Weak HTML assertion**: `looksLikeHtmlDocument` passes on any string containing `<html` anywhere.
6. **`discovery.checkedUiResourceCount` misreports** when only tool checks are selected (reports planned reads, not performed reads).

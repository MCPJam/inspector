# Tasks conformance suite (sdk/src/tasks-conformance)

Validates MCP long-running tasks behavior. Three categories (`dispatch`, `creation`, `lifecycle`), eight check IDs, no weights/severities, same `passed | failed | skipped` + `skipReason` vocabulary as apps, free-string `warnings`.

The runner is wire-centric: it resolves a `TasksWire` — `"extension"` (2026-07-28 tasks extension), `"legacy"` (2025-11-25 `params.task`), or `"none"` — and branches every check on it. `wire: "none"` yields `passed: true` with every check `not-applicable`: a non-tasks server is never penalized (contrast with apps' `ui-tools-present` hard fail).

## The eight checks

| ID | Category | Validates | Semantics |
|---|---|---|---|
| `tasks-wire-resolvable` | dispatch | a negotiated protocol version exists so dispatch doesn't fail closed to `"none"` | Fails only when no negotiated version. Warns (SEP-2663) when the server advertises `io.modelcontextprotocol/tasks` on 2025-11-25, where the capability must be treated as absent |
| `tasks-declaration-hygiene` | dispatch | client-side outbound hygiene over the captured RPC log: `params.task` only on legacy wire, the tasks extension declaration only on extension wire, `none` sends neither | Fails per violation; never skips. NOTE: grades MCPJam's own outbound traffic, not the server |
| `tasks-result-type-discipline` | creation | a task-eligible `tools/call` returns either a normal result or a flat `CreateTaskResult` with `resultType: "task"` + non-empty `taskId` | Raw-wire undiscriminated task → fail; call threw → fail; declined task with object result → pass; shape violations → fail. Redundant nested `task` object = warning |
| `tasks-undeclared-creation-refused` | creation | an undeclared `tools/call` must not yield a `CreateTaskResult` (tasks.md:61) | `not-applicable` off extension wire. Created → fail; no JSON-RPC response → fail ("never tested"); answered → pass; refused → pass, warning when code ≠ −32003. Detection reads decoded result, the `_meta["io.mcpjam/tasks/create-task-result"]` stash, AND the raw wire |
| `tasks-undeclared-capability-rejected` | lifecycle | `tasks/get`, `tasks/update`, `subscriptions/listen` (5s cap), `tasks/cancel` sent without the declaration must each get −32003 | `not-applicable` off extension; `could-not-run` if no raw seam or no task. Per-probe outcomes: `rejected`/`answered`/`wrong-code`/`no-response`/`probe-failed`/`unsupported`. −32601 is a warning only for `subscriptions/listen`; on `tasks/*` it's a real failure |
| `tasks-ttl-shape` | lifecycle | extension: `ttlMs` must be `number \| null` (required), `pollIntervalMs` number when present; legacy: `ttl`/`pollInterval` numbers when present | Other-era field presence = warning; wrong type = violation. `could-not-run` when no final task |
| `tasks-inline-result` | lifecycle | extension: a `completed` task carries `result` inline on `tasks/get` (no `tasks/result` in the extension), `failed` task carries object `error`; legacy: `tasks/result` returns an object | `could-not-run` if the task never reached terminal status within `pollTimeoutMs` (message names `--poll-timeout`) |
| `tasks-mcp-name-routing` | lifecycle | over HTTP + extension wire, `tasks/get` leaves with `Mcp-Name: <taskId>` (captured by monkey-patching `globalThis.fetch`) and the server accepts it | `not-applicable` on stdio or off extension wire; fails on routed-call error, `mcp-name` ≠ taskId, or no `Mcp-Name` request observed |

Terminal statuses: `completed`, `failed`, `cancelled` (`"canceled"` deliberately not accepted). Error codes in play: −32003 (missing required client capability), −32601 (method not found), −32001.

## Runner flow end to end

One ephemeral connection (serverId `__tasks_conformance__`) with an RPC logger mirroring every message into `sent[]`/`received[]`. Sequence: `getTasksSupport` → `getNegotiatedProtocolVersion` → `getServerCapabilities` → wire check → `listTools` → resolve probe tool → provoke one task → capture raw creation → result-type discipline → undeclared-creation probe → poll to terminal (respects the task's own poll interval, default 250ms, bounded by `pollTimeoutMs` default 30s) → ttl-shape → inline-result → Mcp-Name routing → **undeclared mutating probes last on purpose** (`tasks/update`/`tasks/cancel` mutate; probe order get → update → listen → cancel) → declaration hygiene → verdict. Connect failure returns a single synthetic failed `tasks-wire-resolvable`.

**Probe-tool resolution is the crux**: explicit `toolName` not listed by the server → blocking error quoting the name and listing up to 10 available tools; no `toolName` on extension wire → blocking (see 2026 note below); on legacy, auto-selection prefers `taskSupport: "required"` over `"optional"`.

## The 2026-07-28 breakage (why not-applicable vs could-not-run exists)

The 2026-07-28 `ToolSchema` strips `execution.taskSupport`, so probe-tool auto-selection can never work on the extension wire. Without `--tool-name`, six of eight checks report `could-not-run`, `outcome: "incomplete"`, `passed: false`, with an `incompleteReason` naming `--tool-name`, `execution.taskSupport`, `2026-07-28`, and the tools the server does list. This is the bug the `not-applicable`/`could-not-run` split was introduced to kill — previously "two of eight passing" was reported as conformance.

## Edge cases the tests pin (real cheat vectors)

- **Invisible task** (`omitCreateResultType`): a `CreateTaskResult` without `resultType: "task"` is decoded downstream as an ordinary tool result, so the check judges the **raw wire** — otherwise a server scores green on the exact interop break.
- **Double violation**: `createTaskForUndeclaredCall + omitCreateResultType` used to pass because the second violation hid the first; raw capture fixes it.
- **Smuggled task**: without `allowTaskResult` the manager parks the payload under `_meta["io.mcpjam/tasks/create-task-result"]`; a naive `result.taskId` detector would pass vacuously.
- **Probe-failed vs no-response**: numeric error `code` = server verdict; string/absent = local SDK error. The RPC log decides: reached the wire → `no-response` (server fault); never left → `probe-failed` ("was NOT tested"). Both fail; neither passes.
- **`ttlMs: null` preserved as present-null** ("unlimited", distinct from absent).
- Legacy 2025-11-25 run: the three extension-only checks skip as `not-applicable`; advertising the extension on 2025-11-25 passes with a "treated as absent" warning.

## Output and scoring

Result mirrors apps: `passed`, `outcome`, `incompleteReason?`, `target`, `checks[]`, `summary`, `durationMs`, `categorySummary`, `discovery` (`protocolVersion?`, `wire`, `toolCount`, `taskCapableToolCount`, `probedTool?`, `createdTaskId?`). Scoring via shared `conformance-score.ts`; warnings count at the `may` tier (−1, cap 5). CLI: `mcpjam tasks conformance` with `--category`, `--check-id`, `--tool-name`, `--tool-args <json>`, `--poll-timeout`, `--reporter`; exit codes 0/1/3 (2 usage).

## Gaps and issues found

1. `tasks-declaration-hygiene` grades the client, not the server — it can never fail on a third-party server's behalf, yet counts as a full point in the score denominator.
2. `captureTaskRequestHeaders` monkey-patches `globalThis.fetch` — process-global, not concurrency-safe if two runs overlap in one process (relevant when fanning out over 1900 connectors).
3. Apps reads `getInitializationInfo?.()` defensively; tasks calls `getNegotiatedProtocolVersion()`/`getTasksSupport()` unguarded — a partially-stubbed manager crashes into the synthetic connect-failure path rather than degrading.
4. Test infrastructure: apps tests use `jest.*`, tasks use `vitest`, both run under vitest via a `globalThis.jest = vi` alias; `jest.config.cjs` exists but isn't wired.

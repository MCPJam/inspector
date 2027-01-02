# Inspector-specific instructions

- `client/`, `server/` and `shared/` each have an `AGENTS.md` with that layer's
  import rules and the check behind each rule. Read it before editing there.
- In server code, use `logger` from `@/utils/logger`, never `console.*`.
  In route catch blocks, use `reportRouteFailure` from `server/utils/route-error-report.ts`.
  `logger.error` sends errors to Sentry; warn/info/debug do not. See
  `docs/server-error-reporting.md` for classification and capture policy.
- `bin/start.js` uses its existing logging helpers. Browser console debugging
  is allowed. Never log credentials or access tokens.
- Before adding an app feature that calls the backend, check
  `server/routes/v1/__tests__/agent-parity/map.ts`: agents need the same
  capability (v1 route → SDK method → operation → MCP and CLI) or a recorded
  reason, and `agent-parity.test.ts` fails until one exists.
- Tests live beside source in `__tests__/`. Reuse `client/src/test/factories.ts`,
  `client/src/test/mocks/`, and `server/routes/mcp/__tests__/helpers/`.
- Choose the test before writing it. See "Property tests first" below.
- For tests that depend on WorkOS behavior, use
  `server/test/support/workos-emulator.ts`. See the WorkOS contract tests
  section in `../CONTRIBUTING.md`.
- After editing `server/services/browserd/daemon/` or anything it imports
  (including `protocol.ts` and WebMCP launch flags), run
  `npm run bundle:browserd -w @mcpjam/inspector` and commit both files in
  `server/services/browserd/dist/`. The sandbox runs this bundle without rebuilding it.
  Playwright version bumps follow `docs/chromium-bump-checklist.md`; rebundling
  does not cover them.
- Eval prompts must discover workspace data or establish fixtures before
  using them. Keep cases focused on the server behavior being tested and
  preserve required discovery steps and prerequisites.

## Property tests first

When code takes many inputs, orders or states (parsers, scrubbers, reducers,
money, retries, replies that can arrive late), write the rule that must always
hold and check it with `checkProperty` from `@mcpjam/testing/property`.
For examples of random inputs, every order of events, and following branches,
see `testing/src/__tests__/` at the repo root.

- Pair each rule with its opposite. "No secret survives" also needs
  "everything else stays as written", or code that deletes everything passes.
- Count the interesting cases with `draw.saw()` and assert the count.
- Break the code on purpose and see the test fail before trusting it.
- For code that reads input we don't control, set `maxMs` to catch endless
  loops and slow regular expressions. It only covers work done before the first
  `await`. Run code that could loop later in a child process the test can stop.
- When a bug could hide behind several conditions in a row, pass
  `followBranches(...)` from `@mcpjam/testing/fuzz` as the `follow` option. It
  costs about 0.5 ms per case, so keep it to a few thousand cases.
- To choose when a reply arrives, use `deferred` from `@mcpjam/testing/unit`
  instead of writing another one.

Add an example test only when it does one of these:

- pins a bug that happened, using the shortest case the property test printed
- fixes an exact output others rely on: a payload, a stored key, user-facing copy
- checks wiring or what a screen shows, with one case per path
- covers an exception the rule leaves out, such as a reserved name

Do not add an example that is one more input to a rule already checked. Delete
an existing example only in the PR that adds or strengthens the rule, after
breaking the code each way the example guards and seeing the property test
catch it. List what you broke in the PR's Deleted section.

## Test cost and coverage

- Name new browser-independent client suites `*.node.test.ts`. Use jsdom for
  browser APIs, React and storage. Keep generated cases in the cheapest layer
  that exercises the behavior, with a separate wiring test where needed.
- For elapsed time use `itWithClock` from `@/test/clock`. Await `advance(ms)`,
  inside `act` for React updates. Use `deferred` for reply order.
- Run `npm run test:diagnose -w @mcpjam/inspector -- <path>` after preparation.
  Compare setup, imports and test time. The CPU and resource samples cover
  tests and hooks. Timer deltas and persistent window or document listeners
  are leads to investigate. One-shot listeners are excluded. Flaky counts
  cover tests that passed on retry. The command adds no retries.
- Run `npm run test:prove:billing -w @mcpjam/inspector` to check that the
  billing properties catch five specific in-memory changes. If an anchor
  moves, review the rule before updating it.
- For a test-only speedup, compare the same filters and worker count on both
  revisions in the same checkout. Time normal runs separately from coverage.
  After `npm run pretest -w @mcpjam/inspector`, set `out` to a fresh absolute
  directory outside the repo for each revision and run
  `npm exec -w @mcpjam/inspector -- vitest run <paths> --maxWorkers=2 --reporter=json --outputFile="$out/results.json" --coverage.enabled --coverage.reporter=json --coverage.reportsDirectory="$out"`.
  Run `node mcpjam-inspector/scripts/compare-test-coverage.mjs <before-dir> <after-dir>`
  to check the same tests ran and each covered statement, function and branch
  arm stayed covered. The comparator expects unchanged source locations.

## Proactive pop-ups

- Use `AnnouncementDialog`, `AnnouncementSpotlight`, or `AnnouncementToast`
  for unsolicited pop-ups. Custom surfaces such as guided tours use
  `useAnnouncementSlot`. The Inspector shell pauses the shared queue during
  onboarding. Don't persist "seen" until the popup gets its turn.
- Keep required prompts, user-triggered dialogs, and action feedback out of
  this queue. The client typecheck flags direct custom toasts, feature
  spotlights, and raw dialogs/popovers that use `defaultOpen`. For openings
  driven by state or effects, verify the trigger in review and test that new
  announcements wait behind an existing one.

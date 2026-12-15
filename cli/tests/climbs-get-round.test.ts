import { measurement } from "../../sdk/tests/fixtures/climb-measurement.js";
/**
 * `mcpjam cloud climbs get` prints the climb as the REST route answers it, so
 * the baseline run's client and models, and a member's reason and time for a
 * keep or revert, reach a script reading the JSON. A climb from before the
 * platform recorded them reads without them.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Command } from "commander";
import { registerClimbsCommands } from "../src/commands/climbs.js";
import { addPlatformOptions } from "../src/lib/platform-command.js";
import { captureProcessOutput } from "./support/cli-run.js";

const PROJECT_ID = "project-1";
const PROJECT = {
  id: PROJECT_ID,
  name: "Checkout",
  description: null,
  icon: null,
  organizationId: "org-a",
  visibility: null,
  createdAt: 1,
  updatedAt: 2,
};
const CLIMB = {
  id: "climb-1",
  projectId: PROJECT_ID,
  suiteId: "suite-1",
  baselineRunId: "run-0",
  serverId: "real",
  targets: [{ key: "pass_rate", kind: "pass_rate", title: "Pass rate" }],
  state: "ready",
  bestRunId: "run-1",
  bestRound: 1,
  createdAt: 1,
  updatedAt: 2,
};
const RUN_CONTEXT = { hostConfigId: "host-1", clientName: "Cursor", models: ["model-a"] };
const KEPT = {
  climbId: "climb-1",
  number: 1,
  kind: "change",
  mockServerId: "mock-1",
  mockVersion: 2,
  summary: "Clearer search description",
  aimKey: "pass_rate",
  runId: "run-1",
  againstRunId: "run-0",
  status: "settled",
  verdict: "kept",
  reasons: ["aim_did_not_move"],
  moves: [],
  decidedBy: "member",
  decisionReason: "The pass rate fell only on the real tool's timeouts.",
  decidedAt: 1_765_000_000_000,
  createdAt: 1,
  settledAt: 2,
};

function stubFetch(read: Record<string, unknown>): void {
  globalThis.fetch = (async (target: unknown, init?: RequestInit) => {
    const url = new URL(String(target));
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    if (url.pathname.endsWith("/projects")) return Response.json({ items: [PROJECT] });
    if (key === `GET /api/v1/projects/${PROJECT_ID}/climbs/climb-1`) return Response.json(read);
    throw new Error(`unexpected ${key}`);
  }) as typeof fetch;
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

type Printed = { climb: Record<string, unknown>; rounds: unknown[] };

async function getClimb(): Promise<Printed> {
  const program = new Command().name("mcpjam").exitOverride().configureOutput({ writeErr: () => {}, writeOut: () => {} });
  const cloud = program.command("cloud");
  addPlatformOptions(cloud);
  registerClimbsCommands(cloud);
  const { stdout } = await captureProcessOutput(() =>
    program.parseAsync(["cloud", "climbs", "get", "--climb", "climb-1", "--project", PROJECT_ID, "--api-key", "sk_test"], { from: "user" }),
  );
  return JSON.parse(stdout) as Printed;
}

test("get prints the run's client and models, and a member's reason and time", async () => {
  stubFetch({ climb: { ...CLIMB, runContext: RUN_CONTEXT }, baseline: {}, rounds: [KEPT] });
  const printed = await getClimb();
  assert.deepEqual(printed.climb.runContext, RUN_CONTEXT);
  assert.deepEqual(printed.rounds, [KEPT]);
});

test("get preserves measured comparisons alongside a member decision", async () => {
  const measured = { ...KEPT, measurement };
  stubFetch({ climb: CLIMB, baseline: {}, rounds: [measured] });
  assert.deepEqual((await getClimb()).rounds, [measured]);
});

test("get prints a climb from before they were recorded without them", async () => {
  const { decisionReason: _reason, decidedAt: _at, ...older } = KEPT;
  stubFetch({ climb: CLIMB, baseline: {}, rounds: [{ ...older, decidedBy: "rule" }] });
  const printed = await getClimb();
  assert.equal("runContext" in printed.climb, false);
  assert.deepEqual(printed.rounds, [{ ...older, decidedBy: "rule" }]);
});

test("get waits out the per-key burst limit rather than failing", async () => {
  // `climbs round` makes about twenty calls, more than the burst of ten a key gets.
  const read = { climb: CLIMB, baseline: {}, rounds: [KEPT] };
  let refused = 0;
  globalThis.fetch = (async (target: unknown) => {
    const url = new URL(String(target));
    if (url.pathname.endsWith("/projects")) return Response.json({ items: [PROJECT] });
    if (refused === 0) {
      refused += 1;
      const body = { code: "RATE_LIMITED", message: "API key rate limit exceeded. Slow down and retry." };
      return Response.json(body, { status: 429, headers: { "Retry-After": "0" } });
    }
    return Response.json(read);
  }) as typeof fetch;
  const printed = await getClimb();
  assert.equal(refused, 1);
  assert.deepEqual(printed.rounds, [KEPT]);
});

test("round's timeout advises checking registration and reusing the key", async () => {
  // Every call hangs until the client gives up.
  globalThis.fetch = ((_target: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
    })) as typeof fetch;
  const program = new Command()
    .name("mcpjam")
    .exitOverride()
    .configureOutput({ writeErr: () => {}, writeOut: () => {} })
    .option("--timeout <ms>", "Request timeout", (v: string) => Number.parseInt(v, 10), 30_000);
  const cloud = program.command("cloud");
  addPlatformOptions(cloud);
  registerClimbsCommands(cloud);
  const args = ["--timeout", "50", "cloud", "climbs", "round", "--climb", "climb-1", "--mock", "m", "--summary", "No change", "--baseline", "--request-key", "retry-1"];
  await captureProcessOutput(() =>
    assert.rejects(program.parseAsync([...args, "--project", PROJECT_ID, "--api-key", "sk_test"], { from: "user" }), (error: Error) => {
      assert.match(error.message, /timed out after 50ms/);
      assert.match(error.message, /climbs get --climb/);
      assert.match(error.message, /--request-key/);
      assert.doesNotMatch(error.message, /idempotency-key/);
      return true;
    }),
  );
});

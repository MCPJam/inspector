import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Command } from "commander";
import { registerGoalsCommands } from "../src/commands/goals.js";
import { registerSwarmAuthoringCommands } from "../src/commands/swarms.js";
import { addPlatformOptions } from "../src/lib/platform-command.js";

/**
 * `cloud swarms run|plan|stop|resume`, pinned at the request each sends: what
 * the flags launch, the key in the Idempotency-Key header, and the refusals
 * made before any request.
 */

function buildProgram(): Command {
  const program = new Command()
    .name("mcpjam")
    .exitOverride()
    .configureOutput({ writeErr: () => {}, writeOut: () => {} });
  const cloud = program.command("cloud");
  addPlatformOptions(cloud);
  const goals = registerGoalsCommands(cloud);
  registerSwarmAuthoringCommands(cloud, goals);
  return program;
}

const PROJECT_PAGE = {
  items: [
    {
      id: "project-1",
      name: "New",
      description: null,
      icon: null,
      organizationId: "org-a",
      visibility: null,
      createdAt: 1,
      updatedAt: 2,
    },
  ],
};

const LAUNCHED = {
  swarmRunId: "sr_new",
  launch: {
    swarmRunId: "sr_new",
    swarmId: null,
    sourceSwarmRunId: null,
    state: "launching",
    createdAt: 1,
    goals: [],
  },
};

type Sent = { path: string; method: string; key: string | null; body: unknown };

/** Capture the swarm run requests, answering the project read first. */
function capture(): { sent: Sent[]; stderr: string[] } {
  const sent: Sent[] = [];
  const stderr: string[] = [];
  globalThis.fetch = (async (target: unknown, init?: RequestInit) => {
    const url = new URL(String(target));
    if (url.pathname.endsWith("/projects")) return Response.json(PROJECT_PAGE);
    sent.push({
      path: url.pathname,
      method: init?.method ?? "GET",
      key: new Headers(init?.headers).get("idempotency-key"),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Response.json(LAUNCHED, { status: 202 });
  }) as typeof fetch;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  process.stderr.write = ((chunk: string) => {
    stderr.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  return { sent, stderr };
}

const realFetch = globalThis.fetch;
const realWrite = process.stdout.write;
const realError = process.stderr.write;
afterEach(() => {
  globalThis.fetch = realFetch;
  process.stdout.write = realWrite;
  process.stderr.write = realError;
});

function run(args: string[]) {
  const argv = ["cloud", "swarms", ...args, "--api-key", "sk_test"];
  return buildProgram().parseAsync(argv, { from: "user" });
}

const SWARM_RUNS = "/projects/project-1/swarm-runs";

for (const command of ["plan", "run"]) {
  test(`swarms ${command} sends the request limit and backoff flags`, async () => {
    const { sent } = capture();
    await run([command, "swarm-1", "--mcp-requests-per-minute", "120", "--mcp-backoff", "off"]);
    assert.deepEqual(sent[0]?.body, {
      swarm: "swarm-1",
      mcpTraffic: { requestsPerMinute: 120, backoff: false },
    });
  });
}

test("swarms run sends each exact tool preapproval", async () => {
  const { sent } = capture();
  await run([
    "run", "swarm-1",
    "--preapprove-mcp-tool", "server-1=list_items",
    "--preapprove-mcp-tool", "server-2=read.item",
  ]);
  assert.deepEqual(sent[0]?.body, {
    swarm: "swarm-1",
    preapprovedMcpTools: [
      { serverId: "server-1", toolName: "list_items" },
      { serverId: "server-2", toolName: "read.item" },
    ],
  });
});

test("swarms run launches a swarm's goals, narrowed, with the key given", async () => {
  const { sent, stderr } = capture();
  await run([
    "run",
    "swarm-1",
    "--goal",
    "goal-1",
    "--iterations",
    "2",
    "--idempotency-key",
    "key-1",
  ]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.method, "POST");
  assert.ok(sent[0]!.path.endsWith(SWARM_RUNS));
  assert.equal(sent[0]!.key, "key-1");
  assert.deepEqual(sent[0]!.body, {
    swarm: "swarm-1",
    goalIds: ["goal-1"],
    iterations: 2,
  });
  assert.equal(
    stderr.some((line) => line.includes("idempotency key")),
    false,
    "a key the caller gave is not printed back"
  );
});

test("swarms run launches exactly the goals given, and prints the key it made", async () => {
  const { sent, stderr } = capture();
  await run(["run", "--goal", "goal-1", "--goal", "goal-2"]);
  assert.deepEqual(sent[0]!.body, {
    goals: [{ goalId: "goal-1" }, { goalId: "goal-2" }],
  });
  const key = sent[0]!.key;
  assert.ok(key, "a launch with no key given still sends one");
  assert.ok(
    stderr.some((line) => line.includes(`--idempotency-key ${key}`)),
    "the made key is printed so a retry can replay the launch"
  );
});

test("swarms run launches a swarm run again with launch-wide overrides", async () => {
  const { sent } = capture();
  await run([
    "run",
    "--swarm-run",
    "sr_old",
    "--environment",
    "env-1",
    "--environment",
    "env-2",
    "--expected-sponsored",
    "3",
    "--idempotency-key",
    "key-2",
  ]);
  assert.deepEqual(sent[0]!.body, {
    swarmRun: "sr_old",
    environmentIds: ["env-1", "env-2"],
    expectedSponsored: 3,
  });
});

test("swarms run refuses a request that names nothing or two things, before any request", async () => {
  for (const args of [
    ["run"],
    ["run", "swarm-1", "--swarm-run", "sr_1"],
    ["run", "swarm-1", "--iterations", "6"],
    ["run", "swarm-1", "--expected-sponsored", "-1"],
  ]) {
    const { sent } = capture();
    await assert.rejects(run(args), Error, args.join(" "));
    assert.equal(sent.length, 0, `${args.join(" ")} sent a request`);
  }
});

test("swarms plan sends the same request to the plan route, with no key", async () => {
  const { sent } = capture();
  await run(["plan", "swarm-1", "--iterations", "3"]);
  assert.equal(sent.length, 1);
  assert.ok(sent[0]!.path.endsWith(`${SWARM_RUNS}/plan`));
  assert.equal(sent[0]!.key, null);
  assert.deepEqual(sent[0]!.body, { swarm: "swarm-1", iterations: 3 });
});

test("swarms stop and resume post to the swarm run named", async () => {
  const { sent } = capture();
  await run(["stop", "sr_1"]);
  await run(["resume", "sr_1"]);
  assert.deepEqual(
    sent.map(
      ({ method, path }) => `${method} ${path.slice(path.indexOf(SWARM_RUNS))}`
    ),
    [`POST ${SWARM_RUNS}/sr_1/stop`, `POST ${SWARM_RUNS}/sr_1/resume`]
  );
});

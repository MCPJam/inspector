import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Command } from "commander";
import { registerGoalsCommands } from "../src/commands/goals.js";
import { registerSwarmAuthoringCommands } from "../src/commands/swarms.js";
import { addPlatformOptions } from "../src/lib/platform-command.js";

/**
 * `cloud swarms judge`, pinned at the request it sends: the swarm run named,
 * and the sessions and judge model the flags add.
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

type Sent = { path: string; method: string; body: unknown };

/** Capture the judge request, answering the project read first. */
function capture(): { sent: Sent[]; stdout: string[] } {
  const sent: Sent[] = [];
  const stdout: string[] = [];
  globalThis.fetch = (async (target: unknown, init?: RequestInit) => {
    const url = new URL(String(target));
    if (url.pathname.endsWith("/projects")) return Response.json(PROJECT_PAGE);
    sent.push({
      path: url.pathname,
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return Response.json(
      {
        swarmRunId: "sr_1",
        projectId: "project-1",
        status: "pending",
        skipped: [{ sessionId: "s2", reason: "has_verdict" }],
      },
      { status: 202 }
    );
  }) as typeof fetch;
  process.stdout.write = ((chunk: string) => {
    stdout.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  return { sent, stdout };
}

const realFetch = globalThis.fetch;
const realWrite = process.stdout.write;
afterEach(() => {
  globalThis.fetch = realFetch;
  process.stdout.write = realWrite;
});

function run(args: string[]) {
  const argv = [
    "cloud",
    "swarms",
    ...args,
    "--project",
    "project-1",
    "--api-key",
    "sk_test",
  ];
  return buildProgram().parseAsync(argv, { from: "user" });
}

const JUDGE = "/projects/project-1/swarm-runs/sr_1/judge";

test("swarms judge asks for every session without a verdict", async () => {
  const { sent } = capture();
  await run(["judge", "sr_1"]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.method, "POST");
  assert.ok(sent[0]!.path.endsWith(JUDGE));
  assert.deepEqual(sent[0]!.body, {});
});

test("swarms judge names sessions and a judge model, and prints what it skipped", async () => {
  const { sent, stdout } = capture();
  await run([
    "judge",
    "sr_1",
    "--session",
    "s1",
    "--session",
    "s2",
    "--model",
    "anthropic/claude-sonnet-4.5",
  ]);
  assert.deepEqual(sent[0]!.body, {
    sessionIds: ["s1", "s2"],
    model: "anthropic/claude-sonnet-4.5",
  });
  assert.match(stdout.join(""), /has_verdict/);
});

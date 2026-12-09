import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Command } from "commander";
import { registerGoalsCommands } from "../src/commands/goals.js";
import { registerSwarmAuthoringCommands } from "../src/commands/swarms.js";
import { addPlatformOptions } from "../src/lib/platform-command.js";

/**
 * `personas generate` and `goals generate` search the product's docs unless
 * `--no-search` is given (KES-1221), pinned at the body each sends.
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

function capture(): Array<Record<string, unknown>> {
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (target: unknown, init?: RequestInit) => {
    const url = new URL(String(target));
    if (url.pathname.endsWith("/projects")) return Response.json(PROJECT_PAGE);
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ journeys: [] });
  }) as typeof fetch;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  return bodies;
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
  const argv = [
    "cloud",
    ...args,
    "--environment",
    "env-1",
    "--api-key",
    "sk_test",
  ];
  return buildProgram().parseAsync(argv, { from: "user" });
}

const GOALS = [
  "goals",
  "generate",
  "--persona-name",
  "Ada",
  "--persona-role",
  "buyer",
];

test("goals generate and personas generate search the docs by default", async () => {
  const bodies = capture();
  await run(GOALS);
  await run(["personas", "generate"]);
  assert.deepEqual(
    bodies.map((body) => body.searchDocs),
    [true, true],
  );
});

test("--no-search drafts from the tool list only", async () => {
  const bodies = capture();
  await run([...GOALS, "--no-search"]);
  await run(["personas", "generate", "--no-search"]);
  assert.deepEqual(
    bodies.map((body) => body.searchDocs),
    [false, false],
  );
});

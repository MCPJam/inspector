/**
 * `mcpjam cloud climbs changes` reads what a climb kept as the changes to make
 * in the real server, or with `--round` what one round changed on the mock.
 * Scripts read the route's answer as JSON; `--format human` prints the
 * hand-over's prompt as it is, ready to paste into a coding agent.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Command } from "commander";
import type { GetClimbChangesResult } from "@mcpjam/sdk/platform";
import { formatClimbChanges, registerClimbsCommands } from "../src/commands/climbs.js";
import { addGlobalOptions } from "../src/lib/server-config.js";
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
const PROMPT = 'Change the MCP server "Docs" in its source code to match the changes below.';
const HAND_OVER = {
  view: "hand_over",
  climbId: "climb-1",
  server: { id: "real", name: "Docs" },
  mock: { id: "mock-1", name: "Docs (climb 000001)" },
  listing: "saved",
  bestRound: 2,
  fromVersion: 1,
  toVersion: 3,
  keptRounds: [{ number: 2, summary: "Clearer search description" }],
  revertedInside: [],
  keptElsewhere: [],
  changes: [
    {
      target: "tool",
      name: "search",
      path: "tools.search.description",
      instruction: 'Change the description of the tool "search".',
      now: "Searches.",
      to: "Searches the docs by keyword.",
    },
  ],
  prompt: PROMPT,
};
const ROUND = {
  view: "round",
  climbId: "climb-1",
  round: 2,
  against: 0,
  mock: { id: "mock-1", name: "Docs (climb 000001)" },
  listing: "saved",
  fromVersion: 1,
  toVersion: 3,
  changes: [
    {
      target: "tool",
      name: "search",
      path: "tools.search.description",
      kind: "changed",
      summary: 'Changed the description of "search"',
      before: "Searches.",
      beforeFrom: "server",
      after: "Searches the docs by keyword.",
      afterFrom: "mock",
    },
  ],
};

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Answers the changes route with `read`, and records each URL it asked for. */
function stubFetch(read: unknown): URL[] {
  const asked: URL[] = [];
  globalThis.fetch = (async (target: unknown, init?: RequestInit) => {
    const url = new URL(String(target));
    if (url.pathname.endsWith("/projects")) return Response.json({ items: [PROJECT] });
    if (`${init?.method ?? "GET"} ${url.pathname}` === `GET /api/v1/projects/${PROJECT_ID}/climbs/climb-1/changes`) {
      asked.push(url);
      return Response.json(read);
    }
    throw new Error(`unexpected ${init?.method ?? "GET"} ${url.pathname}`);
  }) as typeof fetch;
  return asked;
}

async function changes(...flags: string[]): Promise<string> {
  const program = new Command().name("mcpjam").exitOverride().configureOutput({ writeErr: () => {}, writeOut: () => {} });
  addGlobalOptions(program);
  const cloud = program.command("cloud");
  addPlatformOptions(cloud);
  registerClimbsCommands(cloud);
  const args = ["cloud", "climbs", "changes", "--climb", "climb-1", ...flags, "--project", PROJECT_ID, "--api-key", "sk_test"];
  const { stdout } = await captureProcessOutput(() => program.parseAsync(args, { from: "user" }));
  return stdout;
}

test("changes prints the hand-over as the route answers it, for scripts", async () => {
  const asked = stubFetch(HAND_OVER);
  const printed = JSON.parse(await changes()) as Record<string, unknown>;
  assert.equal(asked.length, 1);
  assert.equal(asked[0]?.searchParams.has("round"), false);
  assert.equal(printed.view, "hand_over");
  assert.deepEqual(printed.changes, HAND_OVER.changes);
  assert.equal(printed.prompt, PROMPT);
});

test("changes --round asks for that round's changes", async () => {
  const asked = stubFetch(ROUND);
  const printed = JSON.parse(await changes("--round", "2")) as Record<string, unknown>;
  assert.equal(asked[0]?.searchParams.get("round"), "2");
  assert.deepEqual(printed.changes, ROUND.changes);
});

test("changes --round preserves unknown skill states even when no mock fields changed", async () => {
  const skillEvidence = { attribution: "unverified", parent: { status: "unknown" }, original: { status: "changed" } };
  stubFetch({ ...ROUND, changes: [], skillEvidence });
  assert.deepEqual(JSON.parse(await changes("--round", "2")).skillEvidence, skillEvidence);
  const human = await changes("--round", "2", "--format", "human");
  assert.match(human, /vs. parent: unknown/);
  assert.doesNotMatch(human, /changed nothing/);
});

test("changes refuses a round that is not a whole number", async () => {
  stubFetch(ROUND);
  await assert.rejects(changes("--round", "two"), /--round/);
});

test("--format human prints the hand-over's prompt as it is", () => {
  const text = formatClimbChanges({ ...HAND_OVER, project: PROJECT } as unknown as GetClimbChangesResult);
  assert.equal(text, PROMPT);
});

test("--format human says when nothing is kept, and which kept rounds the prompt leaves out", () => {
  const empty = { ...HAND_OVER, bestRound: 0, keptRounds: [], changes: [], prompt: "" };
  assert.equal(
    formatClimbChanges(empty as unknown as GetClimbChangesResult),
    "No change is kept yet, so there is nothing to hand over.",
  );
  const split = {
    ...HAND_OVER,
    revertedInside: [{ number: 1, summary: "Shorter titles", decidedBy: "member" }],
    keptElsewhere: [{ number: 3, summary: "Saved answers" }],
  };
  const text = formatClimbChanges(split as unknown as GetClimbChangesResult);
  assert.match(text, /^Change the MCP server "Docs"/);
  assert.match(text, /Round 1 \(Shorter titles\) was reverted after later rounds were built on it/);
  assert.match(text, /Round 3 \(Saved answers\) was kept too, but the best round's mock does not carry its change/);
});

test("--format human prints a round's changes with the real server's value before it", () => {
  const text = formatClimbChanges(ROUND as unknown as GetClimbChangesResult);
  assert.equal(
    text,
    [
      "Round 2 compared with round 0, version 1 to 3 of the mock:",
      "",
      '- Changed the description of "search"',
      "  Before (real server):",
      "    Searches.",
      "  After:",
      "    Searches the docs by keyword.",
    ].join("\n"),
  );
  // The baseline round runs the mock with nothing stated, so it follows the real server.
  const baseline = { ...ROUND, round: 0, against: null, fromVersion: null, toVersion: 1, changes: [] };
  assert.equal(
    formatClimbChanges(baseline as unknown as GetClimbChangesResult),
    "Round 0 changed nothing compared with the real server (version 1).",
  );
});

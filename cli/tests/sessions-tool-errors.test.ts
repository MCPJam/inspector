/**
 * `mcpjam cloud sessions tool-errors`.
 *
 * What these pin: the command reads every page of the run and prints the
 * merged groups; `--single-page` reads one page and prints its `nextCursor`;
 * naming both runs or neither is refused before any request; later pages
 * read the project page 1 resolved; and merged counts say when a page left
 * groups out, which makes them lower bounds.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Command } from "commander";
import { registerSessionsCommands } from "../src/commands/sessions.js";
import { CliError } from "../src/lib/output.js";
import { addPlatformOptions } from "../src/lib/platform-command.js";
import { captureProcessOutput } from "./support/cli-run.js";

const PROJECT = {
  id: "project-1",
  name: "Records",
  description: null,
  icon: null,
  organizationId: "org-a",
  visibility: null,
  createdAt: 1,
  updatedAt: 2,
};

const PATH = "/api/v1/projects/project-1/tool-errors";

function group(calls: number, sessionId: string) {
  return {
    client: {
      id: "target_codex",
      name: "Codex",
      model: null,
      harness: "codex",
    },
    server: "srv_records",
    tool: "list_records",
    stoppedAt: "tool",
    cause: "agent_arguments",
    basis: "stored_schema",
    calls,
    sessions: 1,
    recovered: calls - 1,
    arguments: [{ path: "limit", advertised: { maximum: 100 } }],
    example: {
      sessionId,
      toolCallId: "call_1",
      turn: 0,
      arguments: '{"limit":500}',
      error: "limit is too big",
      reachedServer: true,
    },
  };
}

function page(calls: number, sessionId: string, nextCursor?: string) {
  return {
    run: { kind: "swarm", id: "sr-1" },
    groups: [group(calls, sessionId)],
    groupsOmitted: 0,
    coverage: {
      sessionsTotal: 2,
      sessionsRead: 1,
      sessionsUnreadable: 0,
      failedCalls: calls,
      unknownToolCalls: 0,
      complete: nextCursor === undefined,
    },
    ...(nextCursor ? { nextCursor } : {}),
  };
}

type Captured = { path: string; query: Record<string, string> };

/** The API, answering each tool errors read with the next page. */
function stubFetch(pages: unknown[]): Captured[] {
  const requests: Captured[] = [];
  globalThis.fetch = (async (target: unknown) => {
    const url = new URL(String(target));
    if (url.pathname.endsWith("/projects")) {
      return Response.json({ items: [PROJECT] });
    }
    requests.push({
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
    });
    return Response.json(pages.shift());
  }) as typeof fetch;
  return requests;
}

function buildProgram(): Command {
  const program = new Command()
    .name("mcpjam")
    .exitOverride()
    .configureOutput({ writeErr: () => {}, writeOut: () => {} });
  const cloud = program.command("cloud");
  addPlatformOptions(cloud);
  registerSessionsCommands(cloud);
  return program;
}

async function run(args: string[]): Promise<Record<string, unknown>> {
  const { stdout } = await captureProcessOutput(() =>
    buildProgram().parseAsync(
      [
        "cloud",
        "sessions",
        "tool-errors",
        ...args,
        "--project",
        "project-1",
        "--api-key",
        "sk_test",
      ],
      { from: "user" },
    ),
  );
  return JSON.parse(stdout);
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("reads every page and prints the merged groups", async () => {
  const requests = stubFetch([page(2, "s1", "c2"), page(3, "s2")]);

  const printed = await run(["--swarm-run", "sr-1", "--session-limit", "1"]);

  assert.deepEqual(requests, [
    { path: PATH, query: { swarmRunId: "sr-1", sessionLimit: "1" } },
    {
      path: PATH,
      query: { swarmRunId: "sr-1", sessionLimit: "1", cursor: "c2" },
    },
  ]);
  assert.equal(printed.pages, 2);
  const [merged] = printed.groups as Array<Record<string, unknown>>;
  assert.equal(merged?.calls, 5);
  assert.equal(merged?.sessions, 2);
  assert.equal(merged?.recovered, 3);
  assert.equal((merged?.example as { sessionId: string }).sessionId, "s1");
  assert.deepEqual(printed.coverage, {
    sessionsTotal: 2,
    sessionsRead: 2,
    sessionsUnreadable: 0,
    failedCalls: 5,
    unknownToolCalls: 0,
    complete: true,
  });
  assert.equal(printed.nextCursor, undefined);
});

test("--single-page prints one page and its nextCursor", async () => {
  const requests = stubFetch([page(2, "s1", "c2")]);

  const printed = await run(["--eval-run", "run-1", "--single-page"]);

  assert.deepEqual(requests, [{ path: PATH, query: { evalRunId: "run-1" } }]);
  assert.equal(printed.pages, 1);
  assert.equal(printed.nextCursor, "c2");
  assert.equal((printed.coverage as { complete: boolean }).complete, false);
});

test("naming both runs or neither is refused before any request", async () => {
  for (const args of [[], ["--swarm-run", "sr-1", "--eval-run", "run-1"]]) {
    const requests = stubFetch([]);
    await assert.rejects(
      run(args),
      (error: unknown) =>
        error instanceof CliError &&
        /exactly one of --swarm-run or --eval-run/.test(error.message),
    );
    assert.deepEqual(requests, []);
  }
});

test("later pages read the project page 1 resolved", async () => {
  // With no --project the default is the most recently updated project, and
  // here another project becomes it between the two pages.
  const newer = { ...PROJECT, id: "project-2", name: "Billing", updatedAt: 9 };
  const listings = [[PROJECT], [newer, PROJECT]];
  const pages = [page(2, "s1", "c2"), page(3, "s2")];
  const paths: string[] = [];
  globalThis.fetch = (async (target: unknown) => {
    const url = new URL(String(target));
    if (url.pathname.endsWith("/projects")) {
      return Response.json({ items: listings.shift() ?? [newer, PROJECT] });
    }
    paths.push(url.pathname);
    return Response.json(pages.shift());
  }) as typeof fetch;

  await captureProcessOutput(() =>
    buildProgram().parseAsync(
      [
        "cloud",
        "sessions",
        "tool-errors",
        "--swarm-run",
        "sr-1",
        "--api-key",
        "sk_test",
      ],
      { from: "user" },
    ),
  );

  assert.deepEqual(paths, [PATH, PATH]);
});

test("says when the merged counts are lower bounds", async () => {
  const first = { ...page(2, "s1", "c2"), groupsOmitted: 1 };
  stubFetch([first, page(3, "s2")]);

  const printed = await run(["--swarm-run", "sr-1"]);

  assert.equal(printed.countsExact, false);
  assert.equal(printed.groupsOmitted, 1);
});

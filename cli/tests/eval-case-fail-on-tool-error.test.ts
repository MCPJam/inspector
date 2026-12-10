import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Command } from "commander";
import { registerEvalCommands } from "../src/commands/eval.js";
import { addPlatformOptions } from "../src/lib/platform-command.js";

/**
 * `--fail-on-tool-error` on `eval cases create` and `eval cases update`,
 * pinned at the request body the case route receives.
 */

function buildProgram(): Command {
  const program = new Command()
    .name("mcpjam")
    .exitOverride()
    .configureOutput({ writeErr: () => {}, writeOut: () => {} });
  const cloud = program.command("cloud");
  addPlatformOptions(cloud);
  registerEvalCommands(cloud);
  return program;
}

const PROJECT = {
  id: "project-1",
  name: "Acme",
  description: null,
  icon: null,
  organizationId: "org-a",
  visibility: null,
  createdAt: 1,
  updatedAt: 2,
};
const SUITE = { id: "suite-1", name: "Smoke", projectId: PROJECT.id };
const CASE = {
  id: "case-1",
  title: "Lists notes",
  steps: [{ id: "s1", kind: "prompt", prompt: "List my notes" }],
  isNegative: false,
  models: [],
  iterations: 1,
  createdAt: 1,
  updatedAt: 2,
};

type Captured = { method: string; url: string; body?: unknown };

function captureRequests(): Captured[] {
  const requests: Captured[] = [];
  globalThis.fetch = (async (target: unknown, init?: RequestInit) => {
    const url = String(target);
    const method = init?.method ?? "GET";
    requests.push({
      method,
      url,
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    const path = new URL(url).pathname;
    if (path.endsWith("/projects")) return Response.json({ items: [PROJECT] });
    if (method === "GET" && path.endsWith("/eval-suites/suite-1")) {
      return Response.json(SUITE);
    }
    if (method === "GET" && path.endsWith("/eval-suites")) {
      return Response.json({ items: [SUITE] });
    }
    if (method === "GET" && path.endsWith("/cases")) {
      return Response.json({ items: [CASE] });
    }
    return Response.json(CASE, { status: method === "POST" ? 201 : 200 });
  }) as typeof fetch;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  return requests;
}

const realFetch = globalThis.fetch;
const realWrite = process.stdout.write;
afterEach(() => {
  globalThis.fetch = realFetch;
  process.stdout.write = realWrite;
});

const write = (requests: Captured[], method: string) =>
  requests.find((r) => r.method === method && /\/cases/.test(r.url));

test("eval cases create sends --fail-on-tool-error false", async () => {
  const requests = captureRequests();
  await buildProgram().parseAsync(
    [
      "cloud",
      "eval",
      "cases",
      "create",
      "--suite",
      "suite-1",
      "--json",
      JSON.stringify({ title: CASE.title, steps: CASE.steps }),
      "--fail-on-tool-error",
      "false",
      "--api-key",
      "sk_test",
    ],
    { from: "user" }
  );
  const create = write(requests, "POST");
  assert.ok(create, "expected a case create request");
  assert.equal((create.body as Record<string, unknown>).failOnToolError, false);
});

test("eval cases update sends --fail-on-tool-error true", async () => {
  const requests = captureRequests();
  await buildProgram().parseAsync(
    [
      "cloud",
      "eval",
      "cases",
      "update",
      "--suite",
      "suite-1",
      "--case",
      "case-1",
      "--fail-on-tool-error",
      "true",
      "--api-key",
      "sk_test",
    ],
    { from: "user" }
  );
  const update = write(requests, "PATCH");
  assert.ok(update, "expected a case update request");
  assert.deepEqual(update.body, { failOnToolError: true });
});

test("eval cases update refuses a --fail-on-tool-error that is not true or false", async () => {
  const requests = captureRequests();
  await assert.rejects(
    buildProgram().parseAsync(
      [
        "cloud",
        "eval",
        "cases",
        "update",
        "--suite",
        "suite-1",
        "--case",
        "case-1",
        "--fail-on-tool-error",
        "no",
        "--api-key",
        "sk_test",
      ],
      { from: "user" }
    ),
    /--fail-on-tool-error takes true or false\./
  );
  assert.equal(write(requests, "PATCH"), undefined);
});

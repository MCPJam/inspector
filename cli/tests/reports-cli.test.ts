/**
 * `mcpjam cloud reports`.
 *
 * What these pin: `create` sends the server it resolves by name, `get
 * --report-version` reads that version, `continue` sends the step, the action
 * and the edit it is given, a malformed edit or an edit the step doesn't take
 * fails before any request, and `export` asks for the version it names. Help
 * lists the group only with the beta.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { PlatformApiClient, PlatformApiError } from "@mcpjam/sdk/platform";
import { Command } from "commander";
import { registerCloudCommands } from "../src/commands/cloud.js";
import { registerReportsCommands } from "../src/commands/reports.js";
import { unavailableCommandPaths } from "../src/lib/feature-visibility.js";
import { addPlatformOptions } from "../src/lib/platform-command.js";
import { captureProcessOutput } from "./support/cli-run.js";

const project = "project-1";
const BASE = `/api/v1/projects/${project}`;
const PROJECT = {
  id: project,
  name: "Acme Notes",
  description: null,
  icon: null,
  organizationId: "org-a",
  visibility: null,
  createdAt: 1,
  updatedAt: 2,
};
const SERVERS = [
  {
    id: "srv-1",
    projectId: project,
    name: "Acme Notes",
    enabled: true,
    transportType: "http",
    url: "https://notes.test/mcp",
    createdAt: 1,
    updatedAt: 2,
  },
];
const REPORT = {
  reportId: "report-1",
  projectId: project,
  serverId: "srv-1",
  productName: "Acme Notes",
  website: "https://acme-notes.example",
  step: "goals_review",
  stepStartedAt: 1,
  stepAttempt: 0,
  failure: null,
  createdBy: "user-1",
  createdAt: 1,
  updatedAt: 1,
  checkpoint: 2,
  history: [],
  approvals: [],
  cancellation: null,
  inventory: null,
  selection: null,
  launch: null,
  endRevisionId: null,
  versions: [],
  documentVersion: null,
  document: null,
};

const PDF = {
  reportId: "report-1",
  version: 2,
  fileName: "evaluation-report-v2.pdf",
  url: "https://files.test/report-1-v2.pdf",
  reused: true,
};

type Request = { key: string; body?: unknown };

function stubFetch(): Request[] {
  const requests: Request[] = [];
  globalThis.fetch = (async (target: unknown, init?: RequestInit) => {
    const url = new URL(String(target));
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ key: key + url.search, body });
    if (key === "GET /api/v1/projects")
      return Response.json({ items: [PROJECT] });
    if (key === `GET ${BASE}/servers`) return Response.json({ items: SERVERS });
    if (key === `POST ${BASE}/reports`)
      return Response.json(REPORT, { status: 201 });
    if (key === `GET ${BASE}/reports/report-1`) return Response.json(REPORT);
    if (key === `POST ${BASE}/reports/report-1/continue`)
      return Response.json(REPORT);
    if (key === `POST ${BASE}/reports/report-1/export`)
      return Response.json(PDF);
    throw new Error(`unexpected ${key}`);
  }) as typeof fetch;
  return requests;
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

async function run(verb: string, args: string[]): Promise<Record<string, any>> {
  const program = new Command()
    .name("mcpjam")
    .exitOverride()
    .configureOutput({ writeErr: () => {}, writeOut: () => {} });
  const cloud = program.command("cloud");
  addPlatformOptions(cloud);
  registerReportsCommands(cloud);
  const { stdout } = await captureProcessOutput(() =>
    program.parseAsync(
      [
        "cloud",
        "reports",
        verb,
        "--project",
        project,
        "--api-key",
        "sk_test",
        ...args,
      ],
      { from: "user" },
    ),
  );
  return JSON.parse(stdout);
}

test("create starts a report on the server it names", async () => {
  const requests = stubFetch();
  const printed = await run("create", [
    "--server",
    "Acme Notes",
    "--product",
    "Acme Notes",
    "--website",
    "https://acme-notes.example",
  ]);
  assert.equal(printed.report.reportId, "report-1");
  assert.deepEqual(requests.at(-1), {
    key: `POST ${BASE}/reports`,
    body: {
      serverId: "srv-1",
      productName: "Acme Notes",
      website: "https://acme-notes.example",
    },
  });
});

test("get --report-version reads that version", async () => {
  const requests = stubFetch();
  await run("get", ["--report", "report-1", "--report-version", "2"]);
  assert.equal(requests.at(-1)?.key, `GET ${BASE}/reports/report-1?version=2`);
});

test("an SDK deadline preserves the distinct continue and export instructions", async (t) => {
  t.mock.method(PlatformApiClient.prototype, "listProjects", async () => {
    throw new PlatformApiError("Request timed out", "TIMEOUT", { status: 0 });
  });
  await assert.rejects(
    run("continue", ["--report", "report-1", "--step", "launching", "--action", "retry"]),
    /mcpjam cloud reports get --report/,
  );
  await assert.rejects(run("export", ["--report", "report-1"]), /printing the PDF/);
});

test("continue approves goals_review with the goals it is given", async () => {
  const requests = stubFetch();
  const goals = {
    goalIds: ["goal-1"],
    environmentIds: ["env-1"],
    sessionsPerGoal: 2,
    testAccount: true,
  };
  await run("continue", [
    "--report",
    "report-1",
    "--step",
    "goals_review",
    "--action",
    "approve",
    "--goals",
    JSON.stringify(goals),
  ]);
  assert.deepEqual(requests.at(-1), {
    key: `POST ${BASE}/reports/report-1/continue`,
    body: {
      step: "goals_review",
      action: "approve",
      goals: { ...goals, personaIds: [] },
    },
  });
});

test("continue saves a selection and approves the named planning revision", async () => {
  const requests = stubFetch();
  const scope = { goals: { personaIds: [], goalIds: [], hostIds: [], sessionsPerGoal: 1 } };
  const args = ["--report", "report-1", "--step", "goals_review"];
  await run("continue", [...args, "--action", "save", "--planning-revision", "0", "--planning", JSON.stringify(scope)]);
  assert.deepEqual(requests.at(-1)?.body, { step: "goals_review", action: "save", expectedPlanningRevision: 0, planning: scope });
  await run("continue", [...args, "--action", "approve", "--planning-revision", "1", "--test-account", "no"]);
  assert.deepEqual(requests.at(-1)?.body, { step: "goals_review", action: "approve", expectedPlanningRevision: 1, testAccount: false });
});

test("continue refuses a malformed edit and one its step doesn't take, before any request", async () => {
  const requests = stubFetch();
  const goals = {
    goalIds: ["goal-1"],
    environmentIds: ["env-1"],
    sessionsPerGoal: 9,
    testAccount: true,
  };
  await assert.rejects(
    run("continue", [
      "--report",
      "report-1",
      "--step",
      "goals_review",
      "--action",
      "approve",
      "--goals",
      JSON.stringify(goals),
    ]),
    /goals\.sessionsPerGoal/,
  );
  await assert.rejects(
    run("continue", [
      "--report",
      "report-1",
      "--step",
      "launching",
      "--action",
      "retry",
      "--goals",
      JSON.stringify({ ...goals, sessionsPerGoal: 2 }),
    ]),
    /`goals` doesn't go with retry at launching/,
  );
  assert.deepEqual(requests, []);
});

test("export asks for the version it names, or else the newest published one", async () => {
  const requests = stubFetch();
  const printed = await run("export", [
    "--report",
    "report-1",
    "--report-version",
    "2",
  ]);
  assert.deepEqual(printed.pdf, PDF);
  await run("export", ["--report", "report-1"]);
  assert.deepEqual(
    requests.filter((request) => request.key.endsWith("/export")),
    [
      { key: `POST ${BASE}/reports/report-1/export`, body: { version: 2 } },
      { key: `POST ${BASE}/reports/report-1/export`, body: {} },
    ],
  );
  await assert.rejects(
    run("export", ["--report", "report-1", "--report-version", "0"]),
    /--report-version/,
  );
});

test("help lists the reports group only with the beta", () => {
  const program = new Command().name("mcpjam");
  registerCloudCommands(program);
  assert.ok(unavailableCommandPaths(program, {}).has("cloud reports"));
  const withBeta = unavailableCommandPaths(program, {
    "evaluation-reports": true,
  });
  assert.equal(withBeta.has("cloud reports"), false);
});

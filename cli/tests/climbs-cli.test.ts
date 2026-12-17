/**
 * `mcpjam cloud climbs get --mock` and the sign-in link on `climbs round`.
 *
 * What these pin: `get` sends the mock it names to the climb read, and a round
 * whose run is refused for the person's sign-in to the mock fails with the
 * climb page's link, before any round is registered.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Command } from "commander";
import { registerClimbsCommands } from "../src/commands/climbs.js";
import { addPlatformOptions } from "../src/lib/platform-command.js";
import { captureProcessOutput } from "./support/cli-run.js";

const project = "project-1";
const BASE = `/api/v1/projects/${project}`;
const PROJECT = {
  id: project,
  name: "Acme Orders",
  description: null,
  icon: null,
  organizationId: "org-a",
  visibility: null,
  createdAt: 1,
  updatedAt: 2,
};
const SERVERS = [
  {
    id: "real",
    projectId: project,
    name: "Acme Orders",
    enabled: true,
    transportType: "http",
    url: "https://x.test/mcp",
    createdAt: 1,
    updatedAt: 2,
  },
  {
    id: "mock-1",
    projectId: project,
    name: "Acme Orders mock",
    enabled: true,
    transportType: "http",
    url: "https://mock.mcpjam.invalid/mock-1",
    createdAt: 1,
    updatedAt: 2,
  },
];
const CLIMB = {
  id: "climb-1",
  projectId: project,
  suiteId: "suite-1",
  baselineRunId: "run-0",
  serverId: "real",
  targets: [{ key: "pass_rate", kind: "pass_rate", title: "Pass rate" }],
  state: "ready",
  bestRunId: "run-0",
  createdAt: 1,
  updatedAt: 1,
};
const MOCK = {
  id: "mock-1",
  name: "Acme Orders mock",
  headVersion: 2,
  signIn: {
    faultsOn: [],
    differsFromBaseline: false,
    yours: { state: "none", missingScopes: [] },
  },
};
const REFUSAL = {
  code: "CONFLICT",
  message: "Sign in to Acme Orders mock once so runs can use it.",
  details: {
    code: "MOCK_SIGN_IN_REQUIRED",
    mockId: "mock-1",
    mockName: "Acme Orders mock",
  },
};

function stubFetch(success = false, launches?: unknown[]): string[] {
  const requests: string[] = [];
  globalThis.fetch = (async (target: unknown, init?: RequestInit) => {
    const url = new URL(String(target));
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    requests.push(key + url.search);
    if (key === "GET /api/v1/projects")
      return Response.json({ items: [PROJECT] });
    if (key === `GET ${BASE}/servers`) return Response.json({ items: SERVERS });
    if (key === `GET ${BASE}/climbs/climb-1`)
      return Response.json({
        experimentLaunchVersion: 1, climb: CLIMB,
        baseline: {},
        rounds: [],
        mock: MOCK,
      });
    if (key === `GET ${BASE}/eval-runs/run-0`)
      return Response.json({
        id: "run-0",
        suiteId: "suite-1",
        status: "completed",
        environment: null,
      });
    if (key === `GET ${BASE}/eval-runs/run-0/iterations`)
      return Response.json({
        items: [{ testCaseId: "case-a", iterationNumber: 1 }],
      });
    if (key === `GET ${BASE}/eval-suites/suite-1/cases`)
      return Response.json({ items: [{ id: "case-a" }] });
    if (key === `GET ${BASE}/eval-runs/run-0/server-facts`)
      return Response.json({ servers: [{ serverId: "real" }] });
    if (key === `GET ${BASE}/mock-servers/mock-1`)
      return Response.json({
        view: "summary",
        id: "mock-1",
        baseServerId: "real",
        headVersion: 2,
        version: 2,
      });
    if (key === `GET ${BASE}/eval-suites`)
      return Response.json({
        items: [
          {
            id: "suite-1",
            name: "Orders",
            description: null,
            projectId: project,
            createdAt: 1,
            updatedAt: 2,
          },
        ],
      });
    if (key === `POST ${BASE}/climbs/climb-1/launch`) {
      launches?.push(JSON.parse(String(init?.body)));
      return success ? Response.json({ runId: "r", number: 0 }) : Response.json(REFUSAL, { status: 409 });
    }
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
  registerClimbsCommands(cloud);
  const { stdout } = await captureProcessOutput(() =>
    program.parseAsync(
      [
        "cloud",
        "climbs",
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

test("get --mock reads the climb with that mock and prints its sign-in", async () => {
  const requests = stubFetch();
  const printed = await run("get", [
    "--climb",
    "climb-1",
    "--mock",
    "Acme Orders mock",
  ]);
  assert.deepEqual(printed.mock, MOCK);
  assert.ok(requests.includes(`GET ${BASE}/climbs/climb-1?mock=mock-1&launchVersion=1`));
});

test("round fails with the climb page's link when the run is refused for sign-in", async () => {
  const requests = stubFetch();
  await assert.rejects(
    run("round", [
      "--request-key", "baseline-1",
      "--climb",
      "climb-1",
      "--mock",
      "Acme Orders mock",
      "--summary",
      "Unchanged",
      "--baseline",
    ]),
    (error: unknown) =>
      /https:\/\/app\.mcpjam\.com\/climbs\/climb-1\?signIn=mock-1&project=project-1/.test(
        String((error as Error).message),
      ),
  );
  assert.ok(
    !requests.some((key) =>
      key.startsWith(`POST ${BASE}/climbs/climb-1/rounds`),
    ),
  );
});

test("the copied baseline command registers its per-climb key and never posts a generic run", async () => {
  const launches: unknown[] = [];
  const requests = stubFetch(true, launches);
  const result = await run("round", [
    "--climb", "climb-1", "--mock", "Acme Orders mock",
    "--summary", "No change, to measure noise", "--baseline", "--request-key", "baseline-climb-1",
  ]);
  assert.partialDeepStrictEqual(launches, [{experiment: {kind: "baseline", requestKey: "baseline-climb-1"}}]);
  assert.equal(result.runId, "r");
  assert.equal(result.round, 0);
  assert.deepEqual(requests.filter(path => path.startsWith("POST")), [`POST ${BASE}/climbs/climb-1/launch`]);
});


test("round --live-skills opts the unchanged mock into live discovery", async () => {
  const launches: unknown[] = [];
  stubFetch(true, launches);
  await run("round", [
    "--climb", "climb-1", "--request-key", "first", "--mock", "mock-1",
    "--summary", "Unchanged", "--baseline", "--live-skills",
  ]);
  assert.partialDeepStrictEqual(launches, [{experiment: {liveSkillsEnabled: true}}]);
});

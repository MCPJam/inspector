import { measurement } from "../../sdk/tests/fixtures/climb-measurement.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getClimbChangesOperation,
  getClimbOperation,
  submitClimbRoundOperation,
} from "@mcpjam/sdk/platform";
import { runPlatformOperation } from "../src/tools/platformTools.js";
import type { PlatformToolContext } from "../src/server.js";

type ToolResult = {
  isError?: boolean;
  content: Array<{ text: string }>;
  structuredContent?: Record<string, any>;
};

const context: PlatformToolContext = {
  getBearerToken: async () => ({ ok: true, token: "user-jwt" }),
  runtimeEnv: {
    PLATFORM_API_URL: "https://staging.example.com/api/v1",
    MCPJAM_APP_ORIGIN: "https://staging.example.com",
  },
  features: { climbs: true },
};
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
    transportType: "http",
    url: "https://x.test/mcp",
  },
  {
    id: "mock-1",
    projectId: project,
    name: "Acme Orders mock",
    transportType: "http",
    url: "https://mock.mcpjam.invalid/mock-1",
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
const signIn = (over: Record<string, unknown>) => ({
  faultsOn: [],
  differsFromBaseline: false,
  yours: { state: "live", missingScopes: [] },
  ...over,
});

function stubApi(mockSignIn: Record<string, unknown>, launches?: unknown[]) {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = new URL(String(input));
      const key = `${init?.method ?? "GET"} ${url.pathname}`;
      requests.push(key + url.search);
      if (url.pathname.endsWith("/projects"))
        return Response.json({ items: [PROJECT] });
      if (key === `GET ${BASE}/climbs/climb-1/changes`)
        return Response.json({ view: "round", skillEvidence: { attribution: "unverified", parent: { status: "unknown" } } });
      if (key === `GET ${BASE}/servers`)
        return Response.json({ items: SERVERS });
      if (key === `GET ${BASE}/climbs/climb-1`) {
        const mock = {
          id: "mock-1",
          name: "Acme Orders mock",
          headVersion: 2,
          signIn: signIn(mockSignIn),
        };
        return Response.json({ experimentLaunchVersion: 1, climb: CLIMB, baseline: {}, rounds: [], mock });
      }
      if (key === `GET ${BASE}/eval-runs/run-0`)
        return Response.json({
          id: "run-0",
          suiteId: "suite-1",
          status: "completed",
          environment: null,
        });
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
      if (key === `GET ${BASE}/eval-runs/run-0/iterations`)
        return Response.json({ items: [{ testCaseId: "case-1", iterationNumber: 1 }] });
      if (key === `GET ${BASE}/eval-suites/suite-1/cases`)
        return Response.json({ items: [{ id: "case-1" }] });
      if (key === `GET ${BASE}/eval-suites`)
        return Response.json({ items: [{ id: "suite-1", name: "Orders", projectId: project }] });
      if (key === `POST ${BASE}/climbs/climb-1/launch`) {
        launches?.push(JSON.parse(String(init?.body)));
        return Response.json({ runId: "r", number: 0 });
      }
      throw new Error(`unexpected ${key}`);
    }),
  );
  return requests;
}

const call = async (
  operation: Parameters<typeof runPlatformOperation>[1],
  input: object,
) => (await runPlatformOperation(context, operation, input)) as ToolResult;

afterEach(() => vi.unstubAllGlobals());

describe("climbs and mock sign-in", () => {
  it("get_climb_changes preserves unknown skill evidence on a selected round", async () => {
    const requests = stubApi({});
    const result = await call(getClimbChangesOperation, { climb: "climb-1", round: 1 });
    expect(requests).toContain(`GET ${BASE}/climbs/climb-1/changes?round=1`);
    expect(result.structuredContent?.skillEvidence).toMatchObject({ parent: { status: "unknown" } });
  });

  it("get_climb reads the climb with the mock it names", async () => {
    const requests = stubApi({});
    const result = await call(getClimbOperation, {
      climb: "climb-1",
      mock: "Acme Orders mock",
    });
    expect(result.structuredContent?.mock?.signIn?.yours).toEqual({
      state: "live",
      missingScopes: [],
    });
    expect(requests).toContain(`GET ${BASE}/climbs/climb-1?mock=mock-1&launchVersion=1`);
  });

  it("get_climb preserves the round measurement without adding it to older rounds", async () => {
    const rounds = [{ number: 0 }, { number: 1, measurement }];
    vi.stubGlobal("fetch", vi.fn(async (input: unknown) => {
      const { pathname } = new URL(String(input));
      if (pathname.endsWith("/projects")) return Response.json({ items: [PROJECT] });
      if (pathname === `${BASE}/climbs/climb-1`) return Response.json({ climb: CLIMB, rounds, baseline: {} });
      throw new Error(`Unexpected read: ${pathname}`);
    }));
    const result = await call(getClimbOperation, { climb: "climb-1" });
    expect(result.structuredContent?.rounds).toEqual(rounds);
  });

  it("submits a round through the dedicated endpoint and returns its receipt", async () => {
    const requests = stubApi({});
    const result = await call(submitClimbRoundOperation, {
      requestKey: "first", climb: "climb-1", mock: "mock-1", kind: "baseline", summary: "Unchanged",
    });
    expect(result.structuredContent).toMatchObject({ runId: "r", round: 0 });
    expect(requests.filter(path => path.startsWith("POST"))).toEqual([`POST ${BASE}/climbs/climb-1/launch`]);
  });

  it("can explicitly request live skill discovery on the unchanged mock", async () => {
    const launches: unknown[] = [];
    stubApi({}, launches);
    await call(submitClimbRoundOperation, {
      requestKey: "first", climb: "climb-1", mock: "mock-1", kind: "baseline",
      summary: "Unchanged", liveSkillsEnabled: true,
    });
    expect(launches).toMatchObject([{experiment: {liveSkillsEnabled: true}}]);
  });

  it("submit_climb_round answers a tool error for a fault that is on, before any run starts", async () => {
    const requests = stubApi({ faultsOn: ["refresh-refused"] });
    const result = await call(submitClimbRoundOperation, {
      requestKey: "retry-1",
      climb: "climb-1",
      mock: "Acme Orders mock",
      summary: "Unchanged",
      kind: "baseline",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain(
      "The mock has faults on (refresh-refused).",
    );
    expect(
      requests.some((key) => key.includes("/eval-runs/run-0/iterations")),
    ).toBe(false);
  });
});

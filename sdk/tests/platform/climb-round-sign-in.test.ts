import { describe, expect, it, vi } from "vitest";
import {
  PlatformApiClient,
  PlatformApiError,
  getClimbOperation,
} from "../../src/platform/index.js";
import { createSubmitClimbRoundOperation } from "../../src/platform/climb-operations.js";
import { climbSignInUrl } from "../../src/platform/climb-round-sign-in.js";

const PROJECT = {
  id: "project-1",
  name: "Acme Orders",
  description: null,
  icon: null,
  organizationId: "org-a",
  visibility: null,
  createdAt: 1,
  updatedAt: 2,
};
const server = (id: string, name: string) => ({
  id,
  name,
  projectId: PROJECT.id,
  enabled: true,
  transportType: "http",
  url: `https://${id}.test/mcp`,
  useOAuth: false,
  hasClientSecret: false,
});
const BASE = "/api/v1/projects/project-1";
const CLIMB = {
  id: "climb-1",
  projectId: PROJECT.id,
  suiteId: "suite-1",
  baselineRunId: "run-0",
  serverId: "real",
  targets: [{ key: "pass_rate", kind: "pass_rate", title: "Pass rate" }],
  state: "ready",
  bestRunId: "run-0",
  createdAt: 1,
  updatedAt: 1,
};
const yours = { state: "live", missingScopes: [] };
const signIn = (over: Record<string, unknown> = {}) => ({
  ask: "on-connect",
  challenge: "http",
  scopes: [{ name: "orders:read", description: "Read orders", implies: [] }],
  tools: [{ name: "get_my_orders", rule: ["orders:read"] }],
  registration: {},
  tokens: {},
  sources: {},
  notMocked: [],
  faultsOn: [],
  differsFromBaseline: false,
  liveCallTools: [],
  yours,
  ...over,
});
const mockOf = (over?: Record<string, unknown>) => ({
  id: "mock-1",
  name: "Acme Orders mock",
  headVersion: 4,
  ...(over ? { signIn: signIn(over) } : {}),
});

function clientWith(mock: unknown) {
  const requests: string[] = [];
  const routes: Record<string, unknown> = {
    [`GET ${BASE}/servers`]: {
      items: [
        server("real", "Acme Orders"),
        server("mock-1", "Acme Orders mock"),
      ],
    },
    [`GET ${BASE}/climbs/climb-1`]: {
      experimentLaunchVersion: 1,
      climb: CLIMB,
      baseline: {},
      rounds: [
        {
          runId: "base",
          mockServerId: "mock-1",
          number: 0,
          kind: "baseline",
          status: "settled",
        },
      ],
      mock,
    },
    [`GET ${BASE}/eval-runs/run-0`]: {
      id: "run-0",
      suiteId: "suite-1",
      status: "completed",
      environment: null,
    },
    [`GET ${BASE}/eval-runs/run-0/iterations`]: {
      items: [{ testCaseId: "case-a", iterationNumber: 1 }],
    },
    [`GET ${BASE}/eval-suites/suite-1/cases`]: { items: [{ id: "case-a" }] },
    [`GET ${BASE}/eval-runs/run-0/server-facts`]: {
      servers: [{ serverId: "real" }],
    },
    [`GET ${BASE}/mock-servers/mock-1`]: {
      view: "summary",
      id: "mock-1",
      baseServerId: "real",
      headVersion: 4,
      version: 4,
    },
    [`POST ${BASE}/climbs/climb-1/rounds`]: { number: 1 },
  };
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    requests.push(key + url.search);
    if (key === "GET /api/v1/projects")
      return Response.json({ items: [PROJECT] });
    if (key in routes) return Response.json(routes[key]);
    throw new Error(`unexpected ${key}`);
  });
  const client = new PlatformApiClient({
    baseUrl: "https://api.test/api/v1",
    getAuth: () => "t",
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { client, requests };
}

const input = {
  requestKey: "round-key",
  climb: "climb-1",
  mock: "Acme Orders mock",
  aim: "pass_rate",
  summary: "Clearer order search",
};
const signal = new AbortController().signal;

/** Submit a round whose run starts through `start`, and return the result or the error. */
async function submit(
  mock: unknown,
  start: () => Promise<unknown> = async () => ({
    runId: "run-7",
    roundNumber: 1,
  })
) {
  const { client, requests } = clientWith(mock);
  const execute = vi.fn(start);
  const operation = createSubmitClimbRoundOperation({ execute } as never);
  const outcome = await operation
    .execute(input, { client, signal } as never)
    .catch((error: unknown) => error);
  return { outcome, execute, requests };
}

describe("submit_climb_round sign-in pre-checks", () => {
  it("reads the climb with the round's mock", async () => {
    const { outcome, requests } = await submit(mockOf({}));
    expect(outcome).toMatchObject({ round: 1, runId: "run-7" });
    expect(requests).toContain(
      `GET ${BASE}/climbs/climb-1?mock=mock-1&launchVersion=1`
    );
  });

  it("refuses a fault before the run starts, ahead of a changed sign-in", async () => {
    const { outcome, execute } = await submit(
      mockOf({ faultsOn: ["refresh-refused"], differsFromBaseline: true })
    );
    expect(execute).not.toHaveBeenCalled();
    expect(outcome).toBeInstanceOf(PlatformApiError);
    expect((outcome as PlatformApiError).details).toEqual({
      code: "CLIMB_MOCK_FAULTS_ON",
      mockId: "mock-1",
      mockName: "Acme Orders mock",
      faults: ["refresh-refused"],
    });
    expect((outcome as Error).message).toBe(
      "The mock has faults on (refresh-refused). They break rounds for reasons other than your change. Turn them off, then submit the round again."
    );
  });

  it("refuses a sign-in that differs from the baseline round's version before the run starts", async () => {
    const { outcome, execute } = await submit(
      mockOf({ differsFromBaseline: true })
    );
    expect(execute).not.toHaveBeenCalled();
    expect((outcome as PlatformApiError).details).toEqual({
      code: "CLIMB_SIGN_IN_CHANGED",
      mockId: "mock-1",
      mockName: "Acme Orders mock",
    });
  });

  it("runs a mock with no sign-in, and leaves an older platform's read to the registration check", async () => {
    for (const mock of [mockOf(), undefined, null]) {
      const { outcome, execute } = await submit(mock);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(outcome).toMatchObject({ runId: "run-7", round: 1 });
    }
  });
});

describe("submit_climb_round sign-in link", () => {
  const url =
    "https://app.mcpjam.com/climbs/climb-1?signIn=mock-1&project=project-1";
  const refused = (details: Record<string, unknown>) => async () => {
    throw new PlatformApiError(
      "Sign in to Acme Orders mock once so runs can use it.",
      "CONFLICT",
      { status: 409, details }
    );
  };

  it.each([
    ["MOCK_SIGN_IN_REQUIRED", {}],
    ["MOCK_SIGN_IN_SCOPES_MISSING", { missing: ["orders:write"] }],
    [
      "MOCK_REAL_ACCOUNT_UNAVAILABLE",
      { serverName: "Acme Orders", account: "needs-reconnect" },
    ],
  ])("adds the climb page's link to %s", async (code, extra) => {
    const details = {
      code,
      mockId: "mock-1",
      mockName: "Acme Orders mock",
      ...extra,
    };
    const { outcome, requests } = await submit(mockOf({}), refused(details));
    expect(
      climbSignInUrl({
        projectId: "project-1",
        climbId: "climb-1",
        mockId: "mock-1",
      })
    ).toBe(url);
    const error = outcome as PlatformApiError;
    expect(error).toBeInstanceOf(PlatformApiError);
    expect(error.status).toBe(409);
    expect(error.details).toEqual({ ...details, signInUrl: url });
    expect(error.message).toContain(`then submit the round again: ${url}`);
    expect(
      requests.some((key) =>
        key.startsWith(`POST ${BASE}/climbs/climb-1/rounds`)
      )
    ).toBe(false);
  });

  it("links the mock the refusal names, else the round's, and leaves other errors alone", async () => {
    const bare = await submit(
      mockOf({}),
      refused({ code: "MOCK_SIGN_IN_REQUIRED" })
    );
    expect((bare.outcome as PlatformApiError).details?.signInUrl).toBe(url);
    const other = await submit(
      mockOf({}),
      refused({ code: "MOCK_SIGN_IN_REQUIRED", mockId: "mock-2" })
    );
    expect((other.outcome as PlatformApiError).details?.signInUrl).toBe(
      url.replace("mock-1", "mock-2")
    );
    const billing = await submit(
      mockOf({}),
      refused({ code: "billing_limit_reached" })
    );
    expect(
      (billing.outcome as PlatformApiError).details?.signInUrl
    ).toBeUndefined();
  });

  it("reads the refusal from details.code only", async () => {
    const own = await submit(mockOf({}), async () => {
      throw new PlatformApiError(
        "Sign in to Acme Orders mock once so runs can use it.",
        "MOCK_SIGN_IN_REQUIRED",
        { status: 401, details: { mockId: "mock-1" } }
      );
    });
    expect(
      (own.outcome as PlatformApiError).details?.signInUrl
    ).toBeUndefined();
    const oauth = await submit(mockOf({}), async () => {
      throw new PlatformApiError("Sign in.", "OAUTH_REQUIRED", {
        status: 401,
        details: { mockId: "mock-1" },
      });
    });
    expect(
      (oauth.outcome as PlatformApiError).details?.signInUrl
    ).toBeUndefined();
  });
});

describe("get_climb with a mock", () => {
  it("resolves the mock and returns its sign-in", async () => {
    const { client, requests } = clientWith(mockOf({}));
    const read = await getClimbOperation.execute(
      { climb: "climb-1", mock: "Acme Orders mock" },
      { client, signal } as never
    );
    expect(requests).toContain(
      `GET ${BASE}/climbs/climb-1?mock=mock-1&launchVersion=1`
    );
    expect(read.mock?.signIn?.yours.state).toBe("live");
  });
});

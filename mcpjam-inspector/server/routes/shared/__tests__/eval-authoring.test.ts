import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  formatUnreachableGenerationServersMessage,
  NO_READ_ONLY_TOOLS_MESSAGE,
} from "../../../../shared/eval-generation-errors.js";
import { ConvexError } from "convex/values";
import { ErrorCode, WebRouteError } from "../../web/errors.js";
const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  mutation: vi.fn(),
  fetch: vi.fn(),
  warn: vi.fn(),
  event: vi.fn(),
  selectEnvironment: vi.fn(),
  fetchSuiteRunServerSelection: vi.fn(async () => ({
    serverIds: [] as string[],
    serverNames: [] as string[],
  })),
  captureToolSnapshot: vi.fn(async () => ({
    toolSnapshot: {
      servers: [] as Array<{
        serverId: string;
        tools: unknown[];
        initialize?: { capabilities: Record<string, unknown> };
        captureError?: string;
      }>,
    },
  })),
  createAuthorizedManager: vi.fn(async (..._args: unknown[]) => ({
    manager: { disconnectAllServers: async () => {} },
  })),
}));
vi.mock("../../../services/evals/route-helpers.js", () => ({
  createConvexClient: () => ({
    query: mocks.query,
    mutation: mocks.mutation,
  }),
  requireConvexHttpUrl: () => "https://backend.test",
  captureToolSnapshotForEvalAuthoring: mocks.captureToolSnapshot,
}));
vi.mock("../../web/auth.js", () => ({
  callerContextFromHono: () => ({}),
  createAuthorizedManager: mocks.createAuthorizedManager,
}));
vi.mock("../../v1/evals.js", () => ({
  selectSuiteEnvironmentId: mocks.selectEnvironment,
  fetchSuiteRunServerSelection: mocks.fetchSuiteRunServerSelection,
}));
vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "hosted-token",
}));
vi.mock("../../../utils/logger.js", () => ({ logger: { warn: mocks.warn } }));
vi.mock("../../../utils/request-logger.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/request-logger.js")>()),
  getRequestLogger: () => ({ event: mocks.event }),
}));
import { handleEvalAuthoring } from "../eval-authoring.js";
const app = new Hono();
app.post("/", (c) => handleEvalAuthoring(c, false));
app.post("/local", (c) => handleEvalAuthoring(c, true));
const start = {
  operation: "start",
  input: {
    projectId: "p",
    suiteId: "s",
    requestKey: "key",
    source: "markdown",
    markdown: "case",
  },
};
const post = (body: string) => app.request("/", { method: "POST", body });
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.query.mockResolvedValue({});
  mocks.selectEnvironment.mockReset();
  mocks.selectEnvironment.mockResolvedValue(undefined);
  mocks.fetchSuiteRunServerSelection.mockReset();
  mocks.fetchSuiteRunServerSelection.mockResolvedValue({
    serverIds: [],
    serverNames: [],
  });
  mocks.captureToolSnapshot.mockReset();
  mocks.captureToolSnapshot.mockResolvedValue({
    toolSnapshot: { servers: [] },
  });
});
describe("authoring adapter", () => {
  it.each([
    "{",
    "null",
    "[]",
    JSON.stringify({ operation: "invalid" }),
    "x".repeat(750001),
  ])("rejects invalid input without upstream work %#", async (body) => {
    expect((await post(body)).status).toBe(400);
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.event).not.toHaveBeenCalled();
  });
  it.each(["", "<html>private upstream body</html>"])(
    "returns stable JSON for invalid upstream body %#",
    async (body) => {
      mocks.fetch.mockResolvedValue(
        new Response(body, {
          status: 503,
          headers: { "content-type": "text/html" },
        }),
      );
      const response = await post(JSON.stringify(start));
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({
        code: "authoring_upstream_invalid_response",
        upstreamStatus: 503,
      });
      expect(mocks.warn).toHaveBeenCalledWith(expect.any(String), {
        status: 503,
        contentType: "text/html",
      });
    },
  );
  it("preserves valid upstream JSON and status", async () => {
    mocks.fetch.mockResolvedValue(
      Response.json({ jobId: "job" }, { status: 202 }),
    );
    const response = await post(JSON.stringify(start));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ jobId: "job" });
    expect(mocks.event).not.toHaveBeenCalled();
  });
  it("passes the XAA issuer so a Cross-App Access server can connect", async () => {
    mocks.fetch.mockResolvedValue(
      Response.json({ jobId: "job" }, { status: 202 }),
    );
    await post(JSON.stringify(start));
    expect(mocks.createAuthorizedManager).toHaveBeenCalledTimes(1);
    expect(mocks.createAuthorizedManager.mock.calls[0]?.[7]).toMatchObject({
      pluginComputerRuntime: false,
      xaaIssuer: expect.stringMatching(/^https?:\/\/.+/),
    });
  });
  it("reports a hosted import missing its environment to Sentry", async () => {
    mocks.selectEnvironment.mockRejectedValue(
      new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        "This suite has multiple environments; name the one to use.",
        { reason: "ENVIRONMENT_REQUIRED" },
      ),
    );
    const response = await post(JSON.stringify(start));
    expect(response.status).toBe(400);
    expect(mocks.event).toHaveBeenCalledTimes(1);
    expect(mocks.event).toHaveBeenCalledWith(
      "eval.import.environment_selection.failed",
      { projectId: "p", suiteId: "s", reason: "ENVIRONMENT_REQUIRED" },
      { sentry: true },
    );
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
  it.each([
    { local: true, source: "markdown", reason: "ENVIRONMENT_REQUIRED" },
    { local: false, source: "generation", reason: "ENVIRONMENT_REQUIRED" },
    { local: false, source: "markdown", reason: "ENVIRONMENT_NOT_ATTACHED" },
  ])(
    "does not page for other environment failures: %j",
    async ({ local, source, reason }) => {
      mocks.selectEnvironment.mockRejectedValue(
        new WebRouteError(400, ErrorCode.VALIDATION_ERROR, "Environment error", {
          reason,
        }),
      );
      const response = await app.request(local ? "/local" : "/", {
        method: "POST",
        body: JSON.stringify({
          ...start,
          ...(local ? { convexAuthToken: "local-token" } : {}),
          input: { ...start.input, source },
        }),
      });
      expect(response.status).toBe(400);
      expect(mocks.event).not.toHaveBeenCalled();
      expect(mocks.fetch).not.toHaveBeenCalled();
    },
  );
});

it("reports no read-only tools as a validation error", async () => {
  const response = await post(JSON.stringify({ ...start, input: { ...start.input, options: { toolCoverage: "read-only" } } }));
  expect(response.status).toBe(400);
  expect(await response.text()).toContain(NO_READ_ONLY_TOOLS_MESSAGE);
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("drafts read-only cases for a server that only has resources", async () => {
  mocks.captureToolSnapshot.mockResolvedValue({
    toolSnapshot: {
      servers: [
        {
          serverId: "srv_docs",
          tools: [],
          initialize: { capabilities: { resources: {} } },
        },
      ],
    },
  });
  const resource = { uri: "harbor://policies/refunds", name: "refunds" };
  const disconnectAllServers = vi.fn(async () => {});
  const listResources = vi.fn(async () => {
    expect(disconnectAllServers).not.toHaveBeenCalled();
    return { resources: [resource] };
  });
  mocks.createAuthorizedManager.mockResolvedValueOnce({
    manager: { listResources, disconnectAllServers } as never,
  });
  // The suite's client: it lists and reads resources, but not templates.
  mocks.query.mockImplementation(async (name: string) =>
    name === "hostConfigsV2:getSuiteConfig"
      ? { mcpProfile: { modelResources: { list: true, read: true } } }
      : {},
  );
  mocks.fetch.mockResolvedValue(
    Response.json({ jobId: "job" }, { status: 202 }),
  );
  const response = await post(
    JSON.stringify({
      ...start,
      input: {
        ...start.input,
        source: "generation",
        options: { toolCoverage: "read-only" },
      },
    }),
  );
  expect(response.status).toBe(202);
  const { toolSnapshot } = JSON.parse(mocks.fetch.mock.calls[0]![1].body);
  expect(toolSnapshot.servers[0].resources).toEqual([resource]);
  expect(
    toolSnapshot.builtInTools.map((tool: { name: string }) => tool.name),
  ).toEqual(["list_mcp_resources", "read_mcp_resource"]);
});

it.each([
  ["generation", false],
  ["markdown", true],
])("next to tools, a %s job covers resources: %s", async (source, covered) => {
  const resource = { uri: "harbor://policies/refunds", name: "refunds" };
  mocks.captureToolSnapshot.mockResolvedValue({
    toolSnapshot: {
      servers: [
        {
          serverId: "srv_shop",
          tools: [{ name: "find_order" }],
          initialize: { capabilities: { resources: {} } },
        },
      ],
    },
  });
  mocks.createAuthorizedManager.mockResolvedValueOnce({
    manager: {
      listResources: async () => ({ resources: [resource] }),
      listResourceTemplates: async () => ({ resourceTemplates: [] }),
      disconnectAllServers: async () => {},
    } as never,
  });
  mocks.fetch.mockResolvedValue(
    Response.json({ jobId: "job" }, { status: 202 }),
  );
  const response = await post(
    JSON.stringify({ ...start, input: { ...start.input, source } }),
  );
  expect(response.status).toBe(202);
  const { toolSnapshot } = JSON.parse(mocks.fetch.mock.calls[0]![1].body);
  expect(toolSnapshot.servers[0].resources).toEqual(
    covered ? [resource] : undefined,
  );
});

it("skips read-only filtering on markdown import when tool capture failed so backend returns the refusal", async () => {
  mocks.fetchSuiteRunServerSelection.mockResolvedValue({
    serverIds: ["srv_broken"],
    serverNames: ["broken-mcp"],
  });
  mocks.captureToolSnapshot.mockResolvedValue({
    toolSnapshot: {
      servers: [
        {
          serverId: "srv_broken",
          tools: [],
          captureError: "HTTP 502 Bad Gateway",
        },
      ],
    },
  });
  mocks.fetch.mockResolvedValue(
    Response.json(
      {
        code: "tool_snapshot_capture_failed",
        error:
          "Couldn't list tools for broken-mcp: HTTP 502 Bad Gateway. Check the server connection and try again.",
        failedServers: [
          {
            serverId: "srv_broken",
            serverName: "broken-mcp",
            error: "HTTP 502 Bad Gateway",
          },
        ],
      },
      { status: 400 },
    ),
  );
  const response = await post(
    JSON.stringify({
      ...start,
      input: {
        ...start.input,
        source: "markdown",
        options: { toolCoverage: "read-only" },
      },
    }),
  );
  expect(response.status).toBe(400);
  const body = await response.json();
  expect(body.code).toBe("tool_snapshot_capture_failed");
  expect(body.error).toContain("broken-mcp");
  expect(body.error).toContain("HTTP 502 Bad Gateway");
  expect(body.error).not.toContain(NO_READ_ONLY_TOOLS_MESSAGE);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});

it.each(["read-only", "read-write"] as const)(
  "fails fast with the server name when a generation server is unreachable (%s)",
  async (toolCoverage) => {
    mocks.fetchSuiteRunServerSelection.mockResolvedValue({
      serverIds: ["srv_booking"],
      serverNames: ["booking-demo"],
    });
    mocks.captureToolSnapshot.mockResolvedValue({
      toolSnapshot: {
        servers: [
          {
            serverId: "srv_booking",
            tools: [],
            captureError: "getaddrinfo ENOTFOUND booking-demo.example",
          },
        ],
      },
    });
    const response = await post(
      JSON.stringify({
        operation: "start",
        input: {
          projectId: "p",
          suiteId: "s",
          requestKey: "key",
          source: "generation",
          instructions: "Generate cases",
          options: { toolCoverage },
        },
      }),
    );
    expect(response.status).toBe(502);
    const body = await response.json();
    expect(body.code).toBe(ErrorCode.SERVER_UNREACHABLE);
    expect(body.message).toBe(
      formatUnreachableGenerationServersMessage(["booking-demo"]),
    );
    expect(body.message).not.toContain(NO_READ_ONLY_TOOLS_MESSAGE);
    expect(mocks.fetch).not.toHaveBeenCalled();
  },
);

it("names multiple unreachable servers when generation fails discovery", async () => {
  mocks.fetchSuiteRunServerSelection.mockResolvedValue({
    serverIds: ["srv_1", "srv_2"],
    serverNames: ["booking-demo", "payments-api"],
  });
  mocks.captureToolSnapshot.mockResolvedValue({
    toolSnapshot: {
      servers: [
        { serverId: "srv_1", tools: [], captureError: "ENOTFOUND" },
        { serverId: "srv_2", tools: [], captureError: "ECONNREFUSED" },
      ],
    },
  });
  const response = await post(
    JSON.stringify({
      operation: "start",
      input: {
        projectId: "p",
        suiteId: "s",
        requestKey: "key",
        source: "generation",
        instructions: "Generate cases",
      },
    }),
  );
  expect(response.status).toBe(502);
  expect((await response.json()).message).toBe(
    formatUnreachableGenerationServersMessage(["booking-demo", "payments-api"]),
  );
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("surfaces a connected server's tool-listing refusal instead of calling it unreachable", async () => {
  mocks.fetchSuiteRunServerSelection.mockResolvedValue({
    serverIds: ["srv_mock"],
    serverNames: ["booking-mock"],
  });
  mocks.captureToolSnapshot.mockResolvedValue({
    toolSnapshot: {
      servers: [
        {
          serverId: "srv_mock",
          tools: [],
          captureError: 'MCP error -32602: The mock edits "book_room", which the server does not expose.',
        },
      ],
    },
  });
  const response = await post(
    JSON.stringify({
      operation: "start",
      input: {
        projectId: "p",
        suiteId: "s",
        requestKey: "key",
        source: "generation",
        instructions: "Generate cases",
      },
    }),
  );
  expect(response.status).toBe(502);
  const body = await response.json();
  expect(body.message).toBe(
    'Couldn\'t list tools from booking-mock: The mock edits "book_room", which the server does not expose.',
  );
  expect(body.message).not.toContain("Reconnect");
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("names both servers and what happened with each when one is down and another refuses listTools", async () => {
  mocks.fetchSuiteRunServerSelection.mockResolvedValue({
    serverIds: ["srv_down", "srv_mock"],
    serverNames: ["booking-demo", "booking-mock"],
  });
  mocks.captureToolSnapshot.mockResolvedValue({
    toolSnapshot: {
      servers: [
        {
          serverId: "srv_down",
          tools: [],
          captureError: "getaddrinfo ENOTFOUND booking-demo.example",
        },
        {
          serverId: "srv_mock",
          tools: [],
          captureError: 'MCP error -32602: The mock edits "book_room", which the server does not expose.',
        },
      ],
    },
  });
  const response = await post(
    JSON.stringify({
      operation: "start",
      input: {
        projectId: "p",
        suiteId: "s",
        requestKey: "key",
        source: "generation",
        instructions: "Generate cases",
      },
    }),
  );
  expect(response.status).toBe(502);
  const body = await response.json();
  expect(body.message).toBe(
    'Couldn\'t reach booking-demo. Couldn\'t list tools from booking-mock: The mock edits "book_room", which the server does not expose. Reconnect or pick another server in Suite settings.',
  );
  expect(mocks.fetch).not.toHaveBeenCalled();
});

it("still allows markdown imports when a server failed tool discovery", async () => {
  mocks.fetchSuiteRunServerSelection.mockResolvedValue({
    serverIds: ["srv_booking"],
    serverNames: ["booking-demo"],
  });
  mocks.captureToolSnapshot.mockResolvedValue({
    toolSnapshot: {
      servers: [
        { serverId: "srv_booking", tools: [], captureError: "ENOTFOUND" },
      ],
    },
  });
  mocks.fetch.mockResolvedValue(
    Response.json({ jobId: "job" }, { status: 202 }),
  );
  const response = await post(JSON.stringify(start));
  expect(response.status).toBe(202);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});

it("answers a stale draft's CONFLICT refusal as a 409 with its message", async () => {
  // The backend refuses a stale accept with a ConvexError; mapping it with
  // the bare runtime mapper turned it into a 500 "Server Error".
  mocks.mutation.mockRejectedValue(
    new ConvexError({
      code: "CONFLICT",
      message: "Draft changed. Review it again.",
    }),
  );
  const response = await post(
    JSON.stringify({
      operation: "accept",
      draftId: "d",
      revision: 0,
      acceptedAdditionIds: [],
    }),
  );
  expect(response.status).toBe(409);
  expect(await response.text()).toContain("Draft changed. Review it again.");
});

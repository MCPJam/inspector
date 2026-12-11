import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

// The real lists are empty until the first check lands behind the flag, so
// this file gives them test-only ids. Nothing outside this file sees them.
vi.mock("../../../../../sdk/src/conformance-new-check-ids", () => ({
  NEW_MCP_CHECK_IDS: ["test-new-protocol-check"],
  NEW_MCP_TASKS_CHECK_IDS: [
    "test-new-tasks-check",
    "test-new-tasks-tool-check",
  ],
  NEW_MCP_TASKS_TOOL_CHECK_IDS: ["test-new-tasks-tool-check"],
  NEW_MCP_APPS_CHECK_IDS: ["test-new-apps-check"],
  NEW_OAUTH_CHECK_IDS: ["test-new-oauth-check"],
}));

const runs = vi.hoisted(() => ({
  protocol: vi.fn(),
  apps: vi.fn(),
  tasks: vi.fn(),
  oauth: vi.fn(),
}));

vi.mock("../../shared/conformance", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/conformance")>()),
  runProtocolConformance: runs.protocol,
  runAppsConformance: runs.apps,
  runTasksConformance: runs.tasks,
  startOAuthConformance: runs.oauth,
}));

const rollout = vi.hoisted(() => ({
  verifiedFlagSubject: vi.fn(),
  serverRolloutAnswer: vi.fn(),
}));

vi.mock("../../../utils/flag-identity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/flag-identity")>()),
  verifiedFlagSubject: rollout.verifiedFlagSubject,
}));
vi.mock("../../../utils/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/analytics")>()),
  serverRolloutAnswer: rollout.serverRolloutAnswer,
}));

import conformance from "../conformance.js";
import { resetConformanceNewChecksRolloutForTests } from "../../../utils/conformance-new-checks-rollout.js";

const app = new Hono();
app.use("*", async (c, next) => {
  Object.assign(c, {
    mcpClientManager: {
      getServerConfig: () => ({ url: new URL("https://example.test/mcp") }),
      getConnectionStatus: () => "connected",
    },
  });
  await next();
});
app.route("/api/mcp/conformance", conformance);

async function post(
  suite: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) {
  const res = await app.request(`/api/mcp/conformance/${suite}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ serverId: "server", ...body }),
  });
  return { status: res.status, body: (await res.json()) as { error?: string } };
}

function setFlag(on: boolean | undefined) {
  if (on === undefined) delete process.env.MCPJAM_FEATURE_FLAGS;
  else
    process.env.MCPJAM_FEATURE_FLAGS = JSON.stringify({
      "conformance-new-checks": on,
    });
}

const SUITES = [
  ["protocol", "test-new-protocol-check", runs.protocol],
  ["apps", "test-new-apps-check", runs.apps],
  ["tasks", "test-new-tasks-check", runs.tasks],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  resetConformanceNewChecksRolloutForTests();
  delete process.env.MCPJAM_FEATURE_FLAGS_FILE;
  for (const run of [runs.protocol, runs.apps, runs.tasks])
    run.mockResolvedValue({ result: { checks: [] } });
  runs.oauth.mockResolvedValue({ phase: "authorization_needed" });
});

afterEach(() => setFlag(undefined));

describe.each([
  ["off", false],
  ["not answered", undefined],
] as const)("local run routes with the flag %s", (_name, flag) => {
  beforeEach(() => setFlag(flag));

  it.each(SUITES)(
    "%s refuses a new check like an unknown check id",
    async (suite, id, run) => {
      const refused = await post(suite, { checkIds: [id] });
      const typo = await post(suite, { checkIds: ["no-such-check"] });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe(typo.body.error);
      // The error may list the ids a run can name; a hidden one is not among them.
      expect(refused.body.error).not.toContain("test-new-");
      expect(run).not.toHaveBeenCalled();
    },
  );

  it.each(SUITES)("%s runs without the new checks", async (suite, _id, run) => {
    // A browser cannot turn the flag on for itself.
    const res = await post(suite, { newChecks: true, __newChecks: true });
    expect(res.status).toBe(200);
    expect(run.mock.calls[0]?.[0].newChecks).toBe(false);
    expect(run.mock.calls[0]?.[0]).not.toHaveProperty("__newChecks");
  });

  it("refuses a tool pick for a new Tasks check", async () => {
    const res = await post("tasks", {
      checkOverrides: { "test-new-tasks-tool-check": { toolName: "tool" } },
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe(
      "Check test-new-tasks-tool-check does not accept a tool override",
    );
    expect(runs.tasks).not.toHaveBeenCalled();
  });

  it("starts OAuth without the new checks", async () => {
    await post("oauth/start", { callbackOrigin: "http://localhost:6274" });
    expect(runs.oauth.mock.calls[0]?.[0].newChecks).toBe(false);
  });
});

describe("local run routes with the flag on", () => {
  beforeEach(() => setFlag(true));

  it.each(SUITES)("%s runs a new check by id", async (suite, id, run) => {
    const res = await post(suite, { checkIds: [id] });
    expect(res.status).toBe(200);
    expect(run.mock.calls[0]?.[0]).toMatchObject({
      checkIds: [id],
      newChecks: true,
    });
  });

  it.each(SUITES)("%s still refuses an unknown check id", async (suite) => {
    const res = await post(suite, { checkIds: ["no-such-check"] });
    expect(res.status).toBe(400);
  });

  it("takes a tool pick for a new Tasks check", async () => {
    const checkOverrides = {
      "test-new-tasks-tool-check": { toolName: "tool" },
    };
    const res = await post("tasks", { checkOverrides });
    expect(res.status).toBe(200);
    expect(runs.tasks.mock.calls[0]?.[0]).toMatchObject({
      checkOverrides,
      newChecks: true,
    });
  });

  it("starts OAuth with the new checks", async () => {
    await post("oauth/start", { callbackOrigin: "http://localhost:6274" });
    expect(runs.oauth.mock.calls[0]?.[0].newChecks).toBe(true);
  });
});

// No flag file or MCPJAM_FEATURE_FLAGS here: the answer comes from the rollout
// for the identity the request's bearer verifies as.
describe("local run routes with the rollout answering for the bearer", () => {
  const BEARER = { Authorization: "Bearer member-token" };

  beforeEach(() => {
    rollout.verifiedFlagSubject.mockResolvedValue({
      kind: "id",
      distinctId: "guest-1",
      member: false,
    });
    rollout.serverRolloutAnswer.mockResolvedValue(true);
  });

  it.each(SUITES)(
    "%s runs a new check by id for a caller the rollout includes",
    async (suite, id, run) => {
      const res = await post(suite, { checkIds: [id] }, BEARER);
      expect(res.status).toBe(200);
      expect(rollout.verifiedFlagSubject).toHaveBeenCalledWith("member-token");
      expect(rollout.serverRolloutAnswer).toHaveBeenCalledWith(
        "conformance-new-checks",
        "guest-1",
        { deployment: "self_hosted" },
        undefined,
      );
      expect(run.mock.calls[0]?.[0]).toMatchObject({
        checkIds: [id],
        newChecks: true,
      });
    },
  );

  it.each(SUITES)(
    "%s refuses a new check when the request has no bearer",
    async (suite, id, run) => {
      const res = await post(suite, { checkIds: [id] });
      expect(res.status).toBe(400);
      expect(rollout.verifiedFlagSubject).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    },
  );

  it.each(SUITES)(
    "%s refuses a new check when the rollout leaves the caller out",
    async (suite, id, run) => {
      rollout.serverRolloutAnswer.mockResolvedValue(false);
      const res = await post(suite, { checkIds: [id] }, BEARER);
      expect(res.status).toBe(400);
      expect(run).not.toHaveBeenCalled();
    },
  );
});

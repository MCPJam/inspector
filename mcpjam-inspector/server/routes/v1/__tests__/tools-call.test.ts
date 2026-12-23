import { parseWithSchema } from "../../web/auth.js";
import { recordConnectionEffectiveAuth } from "../../../utils/connection-effective-auth.js";
import * as connections from "../../../utils/mcp-connections.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

const { runEphemeralConnectionMock, validateGuestTokenMock } = vi.hoisted(
  () => ({
    runEphemeralConnectionMock: vi.fn(),
    validateGuestTokenMock: vi.fn(),
  })
);

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: validateGuestTokenMock,
}));

vi.mock("../../web/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../web/auth.js")>(
    "../../web/auth.js"
  );
  return { ...actual, runEphemeralConnection: runEphemeralConnectionMock };
});

import v1Routes from "../index.js";

function makeApp(): Hono {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return app;
}

function stubConnection(
  executeTool: ReturnType<typeof vi.fn>,
  body: Record<string, unknown> = {
    serverId: "s1",
    toolName: "echo",
    parameters: {},
  }
) {
  runEphemeralConnectionMock.mockImplementation(
    async (_c, _rawBody, _schema, coreFn) => coreFn({ executeTool }, body)
  );
}

async function postToolsCall(account?: string, path = "call"): Promise<Response> {
  return makeApp().request(`/api/v1/projects/p1/servers/s1/tools/${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer tok",
    },
    body: JSON.stringify({ toolName: "echo", account }),
  });
}

describe("POST /v1/projects/:projectId/servers/:serverId/tools/call", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    validateGuestTokenMock.mockResolvedValue({ valid: false });
  });

  describe("one-off accounts", () => {
    const executeTool = vi.fn().mockResolvedValue({ content: [] });
    const lookup = vi.fn();
    let method: "oauth" | "xaa" | "none";
    const selected = {
      id: "support-id",
      name: "Support",
      kind: "personal",
      isDefault: false,
      needsReconnect: false,
      hostedOnly: true,
      expiresAt: null,
      createdAt: 1,
      updatedAt: 2,
    };
    const group = (connectionId: string) => ({
      serverId: "s1",
      connectionId,
      key: "s1",
      label: "Support",
    });

    beforeEach(() => {
      method = "oauth";
      vi.stubEnv("CONVEX_HTTP_URL", "https://backend.example");
      vi.stubGlobal("fetch", lookup);
      lookup.mockImplementation(async () =>
        Response.json({ account: selected }),
      );
      vi.spyOn(connections, "getManagerConnections").mockReturnValue({
        s1: [group(selected.id)],
      });
      runEphemeralConnectionMock.mockImplementation(
        async (_c, raw, schema, core, options) => {
          const body = parseWithSchema(schema, raw);
          const sets = await options.connectionIdSetsForBody(raw);
          expect(sets).toEqual(
            body.account ? { s1: [selected.id] } : undefined,
          );
          const manager = { executeTool };
          recordConnectionEffectiveAuth(manager, "s1", method);
          return core(manager, body);
        },
      );
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });

    it.each(["Support", "support-id"])(
      "pins %s to the resolved ID",
      async (account) => {
        const res = await postToolsCall(account);
        expect(res.status).toBe(200);
        expect(lookup.mock.calls[0][0]).toBe(
          "https://backend.example/web/oauth/connections/get",
        );
        expect(JSON.parse(lookup.mock.calls[0][1].body)).toEqual({
          projectId: "p1",
          serverId: "s1",
          account: { ref: account },
          view: "api",
        });
        expect(executeTool).toHaveBeenCalledWith("s1", "echo", {});
      },
    );

    it("requires an account on the account-aware SDK route", async () => {
      expect((await postToolsCall("Support", "call-with-account")).status).toBe(200);
      expect(executeTool).toHaveBeenCalledOnce();
      expect((await postToolsCall(undefined, "call-with-account")).status).toBe(400);
      expect(executeTool).toHaveBeenCalledOnce();
    });

    it("leaves the default alone when omitted", async () => {
      expect((await postToolsCall()).status).toBe(200);
      expect(lookup).not.toHaveBeenCalled();
    });

    it.each([{ ids: [] }, { ids: ["work"] }, { ids: ["support-id", "work"] }])(
      "refuses an ignored, different or mixed account set (%s)",
      async ({ ids }) => {
        vi.mocked(connections.getManagerConnections).mockReturnValue({
          s1: ids.map(group),
        });
        expect((await postToolsCall("Support")).status).toBe(409);
        expect(executeTool).not.toHaveBeenCalled();
      },
    );

    it.each(["xaa", "none"] as const)(
      "rejects %s even with a matching ID",
      async (auth) => {
        method = auth;
        const res = await postToolsCall("Support");
        expect(res.status).toBe(409);
        expect(await res.text()).toContain("doesn't use OAuth");
        expect(executeTool).not.toHaveBeenCalled();
      },
    );

    it("stops when the account needs reconnecting", async () => {
      lookup.mockResolvedValueOnce(
        Response.json({ account: { ...selected, needsReconnect: true } }),
      );
      const res = await postToolsCall("Support");
      expect(res.status).toBe(409);
      expect(await res.text()).toContain("Reconnect");
      expect(executeTool).not.toHaveBeenCalled();
    });

    it.each([404, 409])(
      "stops on account lookup failure %i",
      async (status) => {
        lookup.mockResolvedValueOnce(
          Response.json(
            status === 409
              ? {
                  code: "account_name_ambiguous",
                  error: "Duplicate name: person@example.com",
                }
              : { code: "account_not_found" },
            { status },
          ),
        );
        const res = await postToolsCall("person@example.com");
        expect(res.status).toBe(status);
        expect(await res.text()).not.toContain("person@example.com");
        expect(executeTool).not.toHaveBeenCalled();
      },
    );
  });

  it("returns the MCP CallToolResult plus additive durationMs", async () => {
    const executeTool = vi.fn().mockResolvedValue({
      content: [{ type: "text", text: "ok" }],
    });
    stubConnection(executeTool);
    // The route measures with `Date.now()`, whose whole-millisecond truncation
    // does not line up with the timer clock: a real `setTimeout(5)` here
    // measured 4ms on CI and failed a `>= 5` assertion. Do not go back to
    // sleeping for longer than the threshold — that only makes the race rarer,
    // and pays real wall-clock time for it. Stubbing the route's two reads
    // — the same technique as the clock-backward test below — pins the exact
    // number instead of asserting a lower bound against a coarse clock.
    const now = vi.spyOn(Date, "now");
    now.mockReturnValueOnce(1_000).mockReturnValueOnce(1_005);

    try {
      const res = await postToolsCall();

      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        content?: unknown[];
        durationMs?: number;
      };
      expect(body.content).toEqual([{ type: "text", text: "ok" }]);
      expect(body.durationMs).toBe(5);
      expect(executeTool).toHaveBeenCalledWith("s1", "echo", {});
    } finally {
      now.mockRestore();
    }
  });

  it("sends an operation key as the call's _meta so a retried write to a mock applies once", async () => {
    const executeTool = vi.fn().mockResolvedValue({ content: [] });
    stubConnection(executeTool, {
      serverId: "s1",
      toolName: "close_ticket",
      parameters: { id: "123" },
      operationKey: "retry-1",
    });
    await postToolsCall();
    expect(executeTool).toHaveBeenCalledWith("s1", "close_ticket", { id: "123" }, {
      metadata: { "mcpjam.com/operationKey": "retry-1" },
    });
  });

  it("accepts a key of 1 to 256 characters and refuses any other", async () => {
    const { toolsExecuteSchema } = await import("../../web/auth.js");
    const base = { projectId: "p1", serverId: "s1", toolName: "echo" };
    expect(toolsExecuteSchema.safeParse({ ...base, operationKey: "x".repeat(256) }).success).toBe(true);
    expect(toolsExecuteSchema.safeParse({ ...base, operationKey: "" }).success).toBe(false);
    expect(toolsExecuteSchema.safeParse({ ...base, operationKey: "x".repeat(257) }).success).toBe(false);
  });

  it("clamps durationMs to zero when the clock moves backward", async () => {
    const executeTool = vi.fn().mockResolvedValue({
      content: [{ type: "text", text: "ok" }],
    });
    stubConnection(executeTool);
    const now = vi.spyOn(Date, "now");
    now.mockReturnValueOnce(1_000).mockReturnValueOnce(900);

    try {
      const res = await postToolsCall();

      expect(res.status).toBe(200);
      const body = (await res.json()) as { durationMs?: number };
      expect(body.durationMs).toBe(0);
    } finally {
      now.mockRestore();
    }
  });

  it.each([
    ["null", null],
    ["primitive", "ok"],
    ["array", [{ name: "echo" }]],
  ] as const)("preserves a %s result without durationMs", async (_label, result) => {
    stubConnection(vi.fn().mockResolvedValue(result));

    const res = await postToolsCall();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(result);
  });

  it("never overwrites a durationMs the server reported itself", async () => {
    stubConnection(
      vi.fn().mockResolvedValue({
        content: [{ type: "text", text: "ok" }],
        durationMs: 7,
      })
    );

    const res = await postToolsCall();

    expect(res.status).toBe(200);
    // `CallToolResult` allows extra keys. Reporting our own number by
    // destroying the server's is worse than not reporting one.
    expect(await res.json()).toEqual({
      content: [{ type: "text", text: "ok" }],
      durationMs: 7,
    });
  });

  it.each([
    ["taskOptions", { taskOptions: { ttl: 1_000 } }],
    ["allowTaskResult", { allowTaskResult: true }],
  ])("rejects %s with FEATURE_NOT_SUPPORTED", async (_label, extra) => {
    const executeTool = vi.fn();
    stubConnection(executeTool, {
      serverId: "s1",
      toolName: "echo",
      parameters: {},
      ...extra,
    });

    const res = await postToolsCall();
    const body = (await res.json()) as { code?: string };

    expect(res.status).toBe(422);
    expect(body.code).toBe("FEATURE_NOT_SUPPORTED");
    expect(executeTool).not.toHaveBeenCalled();
  });

  it("maps executeTool failures through the v1 error envelope", async () => {
    stubConnection(vi.fn().mockRejectedValue(new Error("tool exploded")));

    const res = await postToolsCall();
    const body = (await res.json()) as { code?: string; message?: string };

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(typeof body.code).toBe("string");
    expect(body.code).not.toBeUndefined();
    expect(body).not.toHaveProperty("durationMs");
  });
});

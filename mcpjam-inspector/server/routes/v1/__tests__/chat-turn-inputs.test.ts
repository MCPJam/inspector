import { Hono } from "hono";
import { getFunctionName } from "convex/server";
import {
  MCPClientManager,
  MCP_SKILLS_EXTENSION_ID,
  withSkillsExtensionCapability,
  type MrtrOperationState,
} from "@mcpjam/sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiTurnMrtrRegistration } from "../../../utils/api-turn-mrtr-collector.js";
import {
  computeMrtrBindingFingerprint,
  deriveServerConfigDigest,
} from "../../../utils/mrtr-hosted-collector.js";
import type { createManualHostedConnection } from "../../web/auth.js";
import { registerApiTurnInputs } from "../chat-turn-inputs.js";

const { query, mutation, drive, getManager } = vi.hoisted(() => ({
  query: vi.fn(),
  mutation: vi.fn(),
  drive: vi.fn(),
  getManager: vi.fn(),
}));
vi.mock("../../web/auth.js", async (original) => ({
  ...(await original<typeof import("../../web/auth.js")>()),
  createManualHostedConnection: getManager,
}));
vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "fixture",
}));
vi.mock("../../../utils/mrtr-hosted-collector.js", async (original) => ({
  ...(await original<typeof import("../../../utils/mrtr-hosted-collector.js")>()),
  resumeMrtrContinuationLeg: drive,
}));
vi.mock("../chat-sessions.js", () => ({
  chatSessionClient: async () => ({ query, mutation }),
}));

const state = {
  turnId: "turn",
  sessionId: "session",
  hostId: "host",
  hostConfigId: "config",
  status: "pending",
  continuationId: "opaque-operation",
  round: 1,
  expiresAt: 1_800_000_000_000,
  toolCallId: "native-call",
  toolName: "server__input",
  responseSubmitted: false,
  forms: [
    {
      key: "profile",
      message: "Enter the required information",
      requestedSchema: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
    },
  ],
};

const target = {
  projectId: "project",
  serverId: "server",
  continuationId: "opaque-operation",
  negotiatedEra: "2026-07-28",
};

function answer(app: Hono, name: unknown, round = 1) {
  return app.request("/chat-sessions/turns/turn/inputs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      round,
      responseKey: `answer-${round}`,
      responses: { profile: { name } },
    }),
  });
}

afterEach(() => {
  query.mockReset();
  mutation.mockReset();
  drive.mockReset();
  getManager.mockReset();
});

function fixture(resumeTurn = vi.fn(async () => new Response(null, { status: 200 }))) {
  const app = new Hono();
  registerApiTurnInputs(app, resumeTurn);
  return app;
}

describe("API turn form inputs", () => {
  it("returns the saved schema and native call correlation while pending", async () => {
    query.mockResolvedValue(state);
    const response = await fixture().request(
      "/chat-sessions/turns/turn/inputs",
    );

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual(state);
    expect(query.mock.calls[0]?.[1]).toEqual({ turnId: "turn" });
  });

  it("submits only the response data and reloads the saved checkpoint", async () => {
    mutation.mockResolvedValueOnce({ outcome: "accepted" }).mockResolvedValueOnce(null);
    query.mockResolvedValueOnce(null).mockResolvedValueOnce(state);
    const response = await fixture().request(
      "/chat-sessions/turns/turn/inputs",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          round: 1,
          responseKey: "answer-1",
          responses: { profile: { name: "Ada" } },
        }),
      },
    );

    expect(response.status).toBe(202);
    expect(mutation.mock.calls[0]?.[1]).toEqual({
      turnId: "turn",
      round: 1,
      responseKey: "answer-1",
      responses: { profile: { name: "Ada" } },
    });
    expect(query).toHaveBeenCalledTimes(2);
  });

  it.each([
    { written: 1, publicOffset: 0 },
    { written: "invalid-output", publicOffset: 2 },
  ])("awaits a cold connection and validates output $written at offset $publicOffset", async ({ written, publicOffset }) => {
    const resume = {
      turnId: "turn", sessionId: "session", hostConfigId: "config",
      executionOwnerToken: "worker", resumeRequestJson: "{}",
      toolCallId: "native-call", toolName: "server__input", serverId: "server",
      inputJson: "{}", resultJson: '{"written":1}',
    };
    const resumeTurn = vi.fn(async () => new Response(null, { status: 200 }));
    const discoveryStarted = Promise.withResolvers<void>();
    const discoveryReady = Promise.withResolvers<void>();
    const operation: MrtrOperationState = {
      opId: "operation", method: "tools/call", round: 1, maxRounds: 3,
      originalParams: { name: "input", arguments: { region: "west" } },
      requestState: "opaque-state",
      pendingInputRequests: {
        profile: {
          method: "elicitation/create",
          params: { mode: "form", ...state.forms[0] },
        },
      },
    };
    const resultPayload = { content: [], structuredContent: { written } };
    const nextForm = { ...state, round: 2 + publicOffset };
    let savedOperation = operation;
    const wire = vi.fn<typeof fetch>(async (_url, init) => {
      if (typeof init?.body !== "string") return new Response(null, { status: 405 });
      const request = JSON.parse(init.body);
      const result = {
        supportedVersions: [target.negotiatedEra],
        capabilities: { tools: {} },
        resultType: "complete",
        ttlMs: 0,
        cacheScope: "private",
        _meta: { "io.modelcontextprotocol/serverInfo": { name: "forms", version: "1" } },
      };
      if (request.method === "server/discover")
        return Response.json({ jsonrpc: "2.0", id: request.id, result });
      if (request.method === "tools/call") {
        const reply = request.params.requestState === "opaque-state"
          ? { resultType: "input_required", requestState: "wire-only /+=" }
          : request.params.requestState === "wire-only /+="
            ? {
                resultType: "input_required", requestState: "second-form",
                inputRequests: operation.pendingInputRequests,
              }
            : request.params.requestState === "second-form"
              ? { ...resultPayload, resultType: "complete" }
              : { content: [], structuredContent: { written: 1 }, resultType: "complete" };
        return Response.json({
          jsonrpc: "2.0", id: request.id, result: reply,
        });
      }
      return Response.json({
        jsonrpc: "2.0", id: request.id,
        result: { ...result, tools: [{
          name: "input",
          inputSchema: {
            type: "object",
            properties: { region: { type: "string", "x-mcp-header": "Region" } },
          },
          outputSchema: {
            type: "object", properties: { written: { type: "number" } }, required: ["written"],
          },
        }] },
      });
    });
    const config = { url: "https://mcp.example.test/mcp" };
    const defaults = { defaultCapabilities: withSkillsExtensionCapability({}) };
    const original = new MCPClientManager({ server: { ...config, baseFetch: wire } }, defaults);
    const registration = createApiTurnMrtrRegistration({
      enabled: true, bearer: "fixture", projectId: target.projectId,
      chatSessionId: "session", authPrincipal: "anonymous", manager: () => original,
    });
    const originalCollector = registration.mrtrInputCollectorForServer("server");
    if (!originalCollector) throw new Error("Missing original form collector");
    original.setMrtrInputCollector("server", originalCollector, registration.mrtrInputOptionsForServer());
    let originalInfo: ReturnType<MCPClientManager["getInitializationInfo"]>;
    let fingerprint: string;
    try {
      await original.listTools("server");
      const originalClient = await original.ensureManagedClient("server");
      if (!originalClient) throw new Error("Missing original MCP client");
      await originalClient.callTool({ name: "input", arguments: { region: "west" } });
      originalInfo = original.getInitializationInfo("server");
      fingerprint = computeMrtrBindingFingerprint({
        serverId: target.serverId, negotiatedEra: target.negotiatedEra,
        serverConfigDigest: deriveServerConfigDigest(original, target.serverId),
        authPrincipal: "anonymous",
      });
    } finally {
      await original.disconnectAllServers();
    }
    expect(originalInfo).toMatchObject({
      protocolVersion: target.negotiatedEra,
      clientCapabilities: {
        elicitation: expect.any(Object),
        extensions: {
          [MCP_SKILLS_EXTENSION_ID]: expect.any(Object),
        },
      },
    });
    let replacementInfo: typeof originalInfo;
    getManager.mockImplementation(async (
      _context, _body, _schema,
      options: Parameters<typeof createManualHostedConnection>[3],
    ) => {
      expect(options?.advertiseSkillsExtension).toBe(true);
      expect(options?.mrtrInputOptionsForServer?.("server")).toEqual(
        registration.mrtrInputOptionsForServer(),
      );
      const baseFetch: typeof fetch = async (url, init) => {
        discoveryStarted.resolve();
        await discoveryReady.promise;
        return wire(url, init);
      };
      const manager = new MCPClientManager({ server: { ...config, baseFetch } }, defaults);
      const collector = options?.mrtrInputCollectorForServer?.("server");
      if (!collector) throw new Error("Missing form collector");
      manager.setMrtrInputCollector(
        "server", collector, options?.mrtrInputOptionsForServer?.("server"),
      );
      drive.mockImplementation(async ({
        driveLeg, submission,
      }: Parameters<typeof import("../../../utils/mrtr-hosted-collector.js").resumeMrtrContinuationLeg>[0]) => {
        replacementInfo = manager.getInitializationInfo("server");
        if (!("responses" in submission)) throw new Error("Missing form response");
        let leg = await driveLeg(savedOperation, submission.responses);
        if (submission.round === 1) {
          if (leg.status !== "input_required") throw new Error("Missing state-only reply");
          leg = await driveLeg(leg.state, {});
          if (leg.status !== "input_required") throw new Error("Missing second form");
          savedOperation = leg.state;
          expect(savedOperation).toMatchObject({ round: 3, requestState: "second-form" });
          return { outcome: "input_required", round: 2, displays: nextForm.forms };
        }
        if (written === 1) {
          expect(leg).toMatchObject({ status: "complete", result: resultPayload });
        } else {
          expect(leg).toMatchObject({ status: "complete", result: { isError: true } });
          expect(JSON.stringify(leg)).not.toContain(written);
        }
        return { outcome: "completed" };
      });
      return { manager };
    });
    query.mockResolvedValueOnce({ ...target, operationRound: 1 }).mockResolvedValueOnce(nextForm)
      .mockResolvedValueOnce(null).mockResolvedValueOnce(nextForm)
      .mockResolvedValueOnce({ ...target, operationRound: 2 }).mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ turnId: "turn", status: "completed" });
    mutation
      .mockResolvedValueOnce({ outcome: "invalid" })
      .mockResolvedValueOnce({ outcome: "accepted" })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ outcome: "duplicate" })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ outcome: "accepted" })
      .mockResolvedValueOnce(resume)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ outcome: "duplicate" })
      .mockResolvedValueOnce(null);
    const app = fixture(resumeTurn);
    const invalid = await answer(app, false, 1 + publicOffset);
    expect(invalid.status).toBe(409);
    expect(await invalid.json()).toMatchObject({
      code: "CONFLICT",
      details: { reason: "FORM_RESPONSE_INVALID" },
    });
    expect(getManager).not.toHaveBeenCalled();
    expect(drive).not.toHaveBeenCalled();
    const corrected = answer(app, "Ada", 1 + publicOffset);
    try {
      await discoveryStarted.promise;
      expect(drive).not.toHaveBeenCalled();
    } finally {
      discoveryReady.resolve();
    }
    const pending = await corrected;
    expect(pending.status).toBe(202);
    expect(await pending.json()).toEqual(nextForm);
    expect(await (await answer(app, "Ada", 1 + publicOffset)).json()).toEqual(nextForm);
    expect((await answer(app, "Grace", 2 + publicOffset)).status).toBe(200);
    expect(await (await answer(app, "Grace", 2 + publicOffset)).json()).toEqual({
      turnId: "turn", status: "completed",
    });
    expect(replacementInfo).toEqual(originalInfo);
    const toolListHeaders = wire.mock.calls.flatMap(([, init]) =>
      typeof init?.body === "string" && JSON.parse(init.body).method === "tools/list"
        ? [new Headers(init.headers).get("MCP-Protocol-Version")]
        : [],
    );
    expect(toolListHeaders.length).toBeGreaterThanOrEqual(2);
    expect(new Set(toolListHeaders)).toEqual(new Set([target.negotiatedEra]));
    const resumedWire = wire.mock.calls.flatMap(([, init]) => {
      if (typeof init?.body !== "string") return [];
      const request = JSON.parse(init.body);
      return request.method === "tools/call"
        ? [{ id: request.id, params: request.params, region: new Headers(init.headers).get("Mcp-Param-Region") }]
        : [];
    });
    expect(resumedWire).toMatchObject([
      { params: operation.originalParams },
      {
        params: {
          ...operation.originalParams,
          requestState: "opaque-state",
          inputResponses: { profile: { action: "accept", content: { name: "Ada" } } },
        },
        region: "west",
      },
      { params: { ...operation.originalParams, requestState: "wire-only /+=" }, region: "west" },
      {
        params: {
          ...operation.originalParams,
          requestState: "second-form",
          inputResponses: { profile: { action: "accept", content: { name: "Grace" } } },
        },
        region: "west",
      },
    ]);
    expect(resumedWire[2].params).not.toHaveProperty("inputResponses");
    expect(new Set(resumedWire.map(({ id }) => id)).size).toBe(4);
    expect(drive).toHaveBeenCalledTimes(2);
    expect(drive).toHaveBeenNthCalledWith(1, expect.objectContaining({
      apiForm: true,
      bindingFingerprint: fingerprint,
      submission: {
        continuationId: "opaque-operation", round: 1,
        responses: { profile: { action: "accept", content: { name: "Ada" } } },
      },
    }));
    expect(drive).toHaveBeenNthCalledWith(2, expect.objectContaining({
      bindingFingerprint: fingerprint,
      submission: {
        continuationId: "opaque-operation", round: 2,
        responses: { profile: { action: "accept", content: { name: "Grace" } } },
      },
    }));
    expect(resumeTurn).toHaveBeenCalledExactlyOnceWith(expect.anything(), resume);
    expect(mutation.mock.calls.map(([ref]) => getFunctionName(ref))).toContain(
      "apiTurnInputs:abandonResult",
    );
  });

  it.each([false, true])("returns only the earlier receipt after a second tool pauses (racing: %s)", async (racing) => {
    const receipt = {
      turnId: "turn", round: 1, status: "completed",
      continuationId: "opaque-operation", toolCallId: "native-call",
    };
    const resumeTurn = vi.fn();
    if (racing) {
      mutation.mockResolvedValueOnce({ outcome: "duplicate", supportsSequentialForms: true })
        .mockResolvedValueOnce(null);
      query.mockResolvedValueOnce(null).mockResolvedValueOnce(receipt);
    } else {
      mutation.mockResolvedValueOnce({ outcome: "replayed", receipt });
    }
    const response = await answer(fixture(resumeTurn), "Ada");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(receipt);
    expect(getManager).not.toHaveBeenCalled();
    expect(resumeTurn).not.toHaveBeenCalled();
    if (racing) {
      expect(query.mock.lastCall?.[1]).toEqual({ turnId: "turn", responseRound: 1 });
    } else {
      expect(query).not.toHaveBeenCalled();
      expect(mutation).toHaveBeenCalledOnce();
    }
  });

  it("refuses a ready legacy connection before claiming the July continuation", async () => {
    const disconnectAllServers = vi.fn(async () => {});
    getManager.mockResolvedValue({
      manager: {
        ensureManagedClient: async () => ({}),
        getInitializationInfo: () => ({ protocolVersion: "2025-11-25" }),
        disconnectAllServers,
      },
    });
    query.mockResolvedValueOnce(target);
    mutation.mockResolvedValueOnce({ outcome: "accepted" });
    const response = await answer(fixture(), "Ada");
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "CONFLICT",
      message: "The server can no longer resume this form.",
    });
    expect(drive).not.toHaveBeenCalled();
    expect(mutation).toHaveBeenCalledTimes(1);
    expect(disconnectAllServers).toHaveBeenCalledOnce();
  });
});

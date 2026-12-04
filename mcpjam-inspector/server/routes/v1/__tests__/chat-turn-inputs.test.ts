import { Hono } from "hono";
import { getFunctionName } from "convex/server";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  deriveServerConfigDigest: () => "configured-server",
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

  it("drives the MCP round and resumes the original turn only after a corrected answer", async () => {
    const resume = {
      turnId: "turn", sessionId: "session", hostConfigId: "config",
      executionOwnerToken: "worker", resumeRequestJson: "{}",
      toolCallId: "native-call", toolName: "server__input", serverId: "server",
      inputJson: "{}", resultJson: '{"written":1}',
    };
    const resumeTurn = vi.fn(async () => new Response(null, { status: 200 }));
    getManager.mockResolvedValue({
      manager: {
        getManagedClient: () => ({}),
        getInitializationInfo: () => ({ protocolVersion: "2026-07-28" }),
        disconnectAllServers: async () => {},
      },
    });
    drive.mockResolvedValue({ outcome: "completed", result: { written: 1 } });
    query.mockResolvedValueOnce({
      projectId: "project", serverId: "server",
      continuationId: "opaque-operation", negotiatedEra: "2026-07-28",
    }).mockResolvedValueOnce(null).mockResolvedValueOnce({ turnId: "turn", status: "completed" });
    mutation
      .mockResolvedValueOnce({ outcome: "invalid" })
      .mockResolvedValueOnce({ outcome: "accepted" })
      .mockResolvedValueOnce(resume)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ outcome: "duplicate" })
      .mockResolvedValueOnce(null);
    const app = fixture(resumeTurn);
    const answer = (name: unknown) => app.request("/chat-sessions/turns/turn/inputs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ round: 1, responseKey: "answer-1", responses: { profile: { name } } }),
    });
    expect((await answer(false)).status).toBe(409);
    expect(drive).not.toHaveBeenCalled();
    expect((await answer("Ada")).status).toBe(200);
    expect((await answer("Ada")).status).toBe(200);
    expect(drive).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      apiForm: true,
      submission: {
        continuationId: "opaque-operation", round: 1,
        responses: { profile: { action: "accept", content: { name: "Ada" } } },
      },
    }));
    expect(resumeTurn).toHaveBeenCalledExactlyOnceWith(expect.anything(), resume);
    expect(mutation.mock.calls.map(([ref]) => getFunctionName(ref))).toContain(
      "apiTurnInputs:abandonResult",
    );
  });
});

import { describe, expect, it, vi } from "vitest";
import { createApiTurnMrtrRegistration } from "../api-turn-mrtr-collector.js";
import { MrtrSuspendedSignal } from "../mrtr-hosted-collector.js";

describe("public API MRTR registration", () => {
  it.each(["form", undefined] as const)("captures form mode %s and resolves the binding lazily", async (mode) => {
    const create = vi.fn(async () => ({
      ok: true as const,
      continuationId: "continuation-1",
      status: "awaiting_input" as const,
      round: 0,
      stateVersion: 1,
      expiresAt: 1000,
      createdAt: 1,
      idempotent: false,
    }));
    const manager = {
      getInitializationInfo: vi.fn(() => ({ protocolVersion: "2026-07-28" })),
      getServerConfig: vi.fn(() => ({ url: "https://mcp.example.test" })),
    };
    let connectedManager: typeof manager | undefined;
    const registration = createApiTurnMrtrRegistration({
      enabled: true,
      bearer: "request-bearer",
      projectId: "project-1",
      chatSessionId: "chat-1",
      authPrincipal: "user-1",
      manager: () => connectedManager as never,
      create: create as never,
      mintId: () => "continuation-1",
      serverName: () => "Example",
    });
    const collector = registration.mrtrInputCollectorForServer("server-1");
    expect(collector).toBeDefined();
    expect(manager.getInitializationInfo).not.toHaveBeenCalled();
    connectedManager = manager;

    const state = {
      opId: "operation-1",
      method: "tools/call",
      originalParams: { name: "collect", arguments: { value: "x" } },
      round: 0,
      maxRounds: 2,
      requestState: "private-state",
      pendingInputRequests: [],
    };
    await expect(collector!({
      state,
      inputRequests: {
        details: {
          method: "elicitation/create",
          params: {
            ...(mode === undefined ? {} : { mode }),
            message: "Details",
            requestedSchema: { type: "object", properties: { name: { type: "string" } } },
          },
        },
      },
    } as never)).rejects.toBeInstanceOf(MrtrSuspendedSignal);

    expect(create).toHaveBeenCalledWith("request-bearer", expect.objectContaining({
      projectId: "project-1",
      chatSessionId: "chat-1",
      operationId: "operation-1",
      negotiatedEra: "2026-07-28",
      bindingFingerprint: expect.any(String),
    }));
    expect(manager.getServerConfig).toHaveBeenCalled();
    const captured = registration.capture()[0];
    expect(captured?.signal).toMatchObject({
      continuationId: "continuation-1",
      operationId: "operation-1",
      round: 0,
    });
    expect(captured?.event).not.toHaveProperty("requestState");
    expect(registration.mrtrInputOptionsForServer().extensionClaims).toContain("openai/elicitation");
  });

  it("does not register when the route is not qualified", () => {
    const registration = createApiTurnMrtrRegistration({
      enabled: false,
      bearer: "",
      projectId: "project-1",
      chatSessionId: "chat-1",
      authPrincipal: "user-1",
      manager: () => undefined,
    });
    expect(registration.mrtrInputCollectorForServer("server-1")).toBeUndefined();
  });

  it("fails closed before persisting for a legacy negotiated era", async () => {
    const create = vi.fn();
    const registration = createApiTurnMrtrRegistration({
      enabled: true,
      bearer: "request-bearer",
      projectId: "project-1",
      chatSessionId: "chat-1",
      authPrincipal: "user-1",
      manager: () => ({
        getInitializationInfo: () => ({ protocolVersion: "2025-03-26" }),
        getServerConfig: () => ({ url: "https://mcp.example.test" }),
      }) as never,
      create: create as never,
    });
    const collector = registration.mrtrInputCollectorForServer("server-1");
    await expect(collector!({
      state: {
        opId: "operation-1",
        method: "tools/call",
        originalParams: { name: "collect", arguments: {} },
        round: 0,
        maxRounds: 2,
        pendingInputRequests: [],
      },
      inputRequests: {
        details: {
          method: "elicitation/create",
          params: {
            mode: "form",
            message: "Details",
            requestedSchema: { type: "object", properties: {} },
          },
        },
      },
    } as never)).rejects.toThrow("only supports managed form input for MCP 2026-07-28");
    expect(create).not.toHaveBeenCalled();
  });
});

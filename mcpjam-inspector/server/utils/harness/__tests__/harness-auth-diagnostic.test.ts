import { afterEach, describe, expect, it, vi } from "vitest";
import {
  classifyHarnessProxyConfigKind,
  logHarnessAuthDiagnostic,
  sanitizeHarnessAuthDiagnostic,
} from "../harness-auth-diagnostic.js";

describe("harness auth diagnostics", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("classifies sealed token versions without retaining their values", () => {
    expect(classifyHarnessProxyConfigKind("mcpjps2.synthetic")).toBe(
      "per-turn-v2",
    );
    expect(classifyHarnessProxyConfigKind("mcpjps4.synthetic")).toBe(
      "session-envelope-v4",
    );
  });

  it("accepts only the sanitized diagnostic fields", () => {
    expect(
      sanitizeHarnessAuthDiagnostic({
        event: "authorization",
        requestStage: "session-auth",
        denialReason: "session-grant-missing",
        currentGrantValid: false,
        turnRelation: "unknown",
      }),
    ).toEqual({
      event: "authorization",
      requestStage: "session-auth",
      denialReason: "session-grant-missing",
      currentGrantValid: false,
      turnRelation: "unknown",
    });
  });

  it("emits sanitized values through the typed VM log and excludes raw fields", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("DO_NOT_TRACK", "1");
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    logHarnessAuthDiagnostic({
      event: "authorization",
      proxyMode: "direct",
      delivery: "mcp-endpoint",
      forwardingKind: "profiled",
      configKinds: ["session-envelope-v4"],
      planReasons: ["scenario turn"],
      sameOrigin: true,
      requestStage: "session-auth",
      denialReason: "session-grant-missing",
      currentGrantValid: false,
      turnRelation: "previous",
      refreshOutcome: "refused",
    });
    const call = output.mock.calls.find(
      ([message]) => message === "[event] harness.auth.diagnostic",
    );
    const record = call?.[1] as Record<string, unknown> | undefined;
    expect(record).toMatchObject({
      event: "harness.auth.diagnostic",
      diagnosticEvent: "authorization",
      proxyMode: "direct",
      delivery: "mcp-endpoint",
      forwardingKind: "profiled",
      configKind: "session-envelope-v4",
      planReason: "scenario turn",
      sameOrigin: true,
      requestStage: "session-auth",
      denialReason: "session-grant-missing",
      currentGrantValid: false,
      turnRelation: "previous",
      refreshOutcome: "refused",
    });
    expect(record).not.toHaveProperty("requestId");
    expect(record).not.toHaveProperty("turnId");
    expect(record).not.toHaveProperty("runId");
    expect(record).not.toHaveProperty("sessionId");
    expect(record).not.toHaveProperty("token");
    expect(record).not.toHaveProperty("url");
    expect(record).not.toHaveProperty("headers");
    output.mockRestore();
  });

  it("does not emit events carrying raw IDs, tokens, URLs, or header values", () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("DO_NOT_TRACK", "1");
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    logHarnessAuthDiagnostic({
      event: "authorization",
      requestStage: "session-auth",
      denialReason: "none",
      currentGrantValid: true,
      turnRelation: "current",
      turnId: "raw-turn-id",
      token: "raw-token",
      url: "https://private.example/path",
      headers: { "X-MCPJam-Proxy-Token": "raw-header" },
    });
    expect(output).not.toHaveBeenCalled();
    output.mockRestore();
  });
});

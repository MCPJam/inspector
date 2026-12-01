import { describe, expect, it, vi } from "vitest";
import { logger } from "../../logger.js";
import {
  classifyHarnessProxyConfigKind,
  logHarnessAuthDiagnostic,
  sanitizeHarnessAuthDiagnostic,
} from "../harness-auth-diagnostic.js";

describe("harness auth diagnostics", () => {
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

  it("does not log events carrying raw IDs, tokens, URLs, or header values", () => {
    const info = vi.spyOn(logger, "info");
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
    expect(info).not.toHaveBeenCalled();
    info.mockRestore();
  });
});

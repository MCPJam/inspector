import { describe, expect, it } from "vitest";
import { CORE_CHECKS } from "../../src/mcp-conformance/checks/core.js";
import { isMissingInputCheck } from "../../src/conformance-input.js";
import { decideConformanceOutcome } from "../../src/conformance-outcome.js";
import type { MCPClientCheckContext } from "../../src/mcp-conformance/types.js";

const CHECK = CORE_CHECKS.find(
  (check) => check.id === "logging-capability-declared"
)!;

function context(options: {
  era: "legacy" | "modern";
  capabilities?: Record<string, unknown>;
  logCount?: number;
  logProbe?: { toolName: string; arguments?: Record<string, unknown> };
  loggingCapabilityProbe?: {
    toolName: string;
    arguments?: Record<string, unknown>;
  };
  levelSetupFails?: boolean;
  toolIsError?: boolean;
  toolThrows?: boolean;
}) {
  let onLogMessage: (() => void) | undefined;
  const calls: Array<{ name: string; arguments?: Record<string, unknown> }> =
    [];
  const loggingLevels: Array<string | undefined> = [];
  const setLevelCalls: string[] = [];
  let removedHandler = false;
  const manager = {
    onLogMessage: (_serverId: string, handler: () => void) => {
      onLogMessage = handler;
    },
    removeNotificationHandler: (
      _serverId: string,
      _method: string,
      handler: () => void
    ) => {
      removedHandler = handler === onLogMessage;
      onLogMessage = undefined;
    },
    setPerRequestLogLevel: (_serverId: string, level?: string) => {
      loggingLevels.push(level);
    },
  };
  const client = {
    setLoggingLevel: async (level: string) => {
      setLevelCalls.push(level);
      if (options.levelSetupFails) throw new Error("set level failed");
    },
    callTool: async (request: {
      name: string;
      arguments?: Record<string, unknown>;
    }) => {
      calls.push(request);
      for (let index = 0; index < (options.logCount ?? 0); index += 1) {
        onLogMessage?.();
      }
      if (options.toolThrows) throw new Error("tool call failed");
      return { content: [], isError: options.toolIsError };
    },
  };
  const ctx = {
    manager,
    client,
    serverId: "server",
    config: {
      era: options.era,
      checkTimeout: 1_000,
      logProbe: options.logProbe,
      loggingCapabilityProbe: options.loggingCapabilityProbe,
    },
    initializationInfo: {
      serverCapabilities: options.capabilities ?? {},
    },
  } as unknown as MCPClientCheckContext;
  return {
    ctx,
    calls,
    loggingLevels,
    setLevelCalls,
    get removedHandler() {
      return removedHandler;
    },
  };
}

describe("logging-capability-declared", () => {
  it("uses its own logging tool when one is configured", async () => {
    const test = context({
      era: "legacy",
      capabilities: { logging: {} },
      logCount: 1,
      logProbe: { toolName: "shared-log" },
      loggingCapabilityProbe: { toolName: "capability-log" },
    });

    const result = await CHECK.run(test.ctx);

    expect(result.status).toBe("passed");
    expect(test.calls).toEqual([{ name: "capability-log", arguments: {} }]);
  });

  it("passes when a legacy server declares logging and sends a log", async () => {
    const test = context({
      era: "legacy",
      capabilities: { logging: {} },
      logCount: 1,
      logProbe: { toolName: "hello-log" },
    });

    const result = await CHECK.run(test.ctx);

    expect(result.status).toBe("passed");
    expect(test.setLevelCalls).toEqual(["debug"]);
    expect(test.calls).toEqual([{ name: "hello-log", arguments: {} }]);
    expect(test.removedHandler).toBe(true);
  });

  it("fails when a modern server sends a log without declaring logging", async () => {
    const test = context({
      era: "modern",
      logCount: 1,
      logProbe: { toolName: "hello-log" },
    });

    const result = await CHECK.run(test.ctx);

    expect(result.status).toBe("failed");
    expect(result.error?.message).toBe(
      "The server sent a log message without declaring the logging capability. Declare the capability and try again."
    );
    expect(test.loggingLevels).toEqual(["debug", undefined]);
    expect(test.setLevelCalls).toEqual([]);
    expect(test.removedHandler).toBe(true);
  });

  it("skips after a successful probe that sends no logs", async () => {
    const test = context({
      era: "modern",
      logProbe: { toolName: "hello-log" },
    });

    const result = await CHECK.run(test.ctx);

    expect(result.status).toBe("skipped");
    expect(result.skipReason).toBe("not-applicable");
    expect(result.error?.message).toBe("The server sent no log messages.");
  });

  it("cannot run without an explicitly selected logging tool", async () => {
    const test = context({ era: "legacy" });

    const result = await CHECK.run(test.ctx);

    expect(result.status).toBe("skipped");
    expect(result.skipReason).toBe("could-not-run");
    expect(result.error?.message).toBe(
      "Could not verify the logging capability. Select a tool that sends logs and check the server connection, then try again."
    );
    const outcome = decideConformanceOutcome([
      { id: "ping", status: "passed" },
      result,
    ]);
    expect(outcome.outcome).toBe("passed");
    expect(isMissingInputCheck(result)).toBe(true);
    expect(test.calls).toEqual([]);
  });

  it("cannot run when the selected tool returns an error without logs", async () => {
    const test = context({
      era: "modern",
      toolIsError: true,
      logProbe: { toolName: "hello-log" },
    });

    const result = await CHECK.run(test.ctx);

    expect(result.status).toBe("skipped");
    expect(result.skipReason).toBe("could-not-run");
    expect(result.error?.message).toBe(
      "Could not verify the logging capability. Select a tool that sends logs and check the server connection, then try again."
    );
  });
});

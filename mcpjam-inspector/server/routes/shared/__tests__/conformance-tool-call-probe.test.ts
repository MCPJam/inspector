import { describe, expect, it, vi } from "vitest";

const { configs } = vi.hoisted(() => ({ configs: [] as unknown[] }));

vi.mock("@mcpjam/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mcpjam/sdk")>()),
  MCPConformanceTest: class {
    constructor(config: unknown) {
      configs.push(config);
    }
    run() {
      return Promise.resolve({ passed: true, checks: [] });
    }
  },
}));

import { runProtocolConformance } from "../conformance.js";

const BASE = {
  serverUrl: "https://example.test/mcp",
  protocolVersion: "2026-07-28",
} as Parameters<typeof runProtocolConformance>[0];

describe("runProtocolConformance tool-call probe", () => {
  it("sends each independent logging probe to the SDK", async () => {
    configs.length = 0;
    await runProtocolConformance({
      ...BASE,
      logProbe: { toolName: "shared-logs" },
      loggingCapabilityProbe: { toolName: "capability-logs" },
      streamNotificationsProbe: { toolName: "stream-logs" },
    });
    expect(configs[0]).toMatchObject({
      logProbe: { toolName: "shared-logs" },
      loggingCapabilityProbe: { toolName: "capability-logs" },
      streamNotificationsProbe: { toolName: "stream-logs" },
    });
  });

  it("sends S129's own tool next to the shared tools/call fixture", async () => {
    configs.length = 0;
    await runProtocolConformance({
      ...BASE,
      toolCallProbe: { toolName: "weather" },
      missingNameHeaderStatusProbe: { toolName: "hello" },
    });
    expect(configs[0]).toMatchObject({
      missingNameHeaderStatusProbe: { toolName: "hello" },
      fixtures: { toolCalls: [{ toolName: "weather" }] },
    });
  });

  it("sends S124's own tool next to the shared tools/call fixture", async () => {
    configs.length = 0;
    await runProtocolConformance({
      ...BASE,
      toolCallProbe: { toolName: "weather" },
      paramHeaderMismatchRejectedProbe: {
        toolName: "hello-region",
        arguments: { region: "eu" },
      },
    });
    expect(configs[0]).toMatchObject({
      paramHeaderMismatchRejectedProbe: {
        toolName: "hello-region",
        arguments: { region: "eu" },
      },
      fixtures: { toolCalls: [{ toolName: "weather" }] },
    });
  });

  it("sends the named tool to the SDK as its one tools/call fixture", async () => {
    configs.length = 0;
    await runProtocolConformance({
      ...BASE,
      toolCallProbe: { toolName: "weather", arguments: { city: "Lima" } },
    });
    expect(configs[0]).toMatchObject({
      fixtures: {
        toolCalls: [{ toolName: "weather", arguments: { city: "Lima" } }],
      },
    });
  });

  it("sends the missing Mcp-Name error code check's own tool beside the fixture", async () => {
    configs.length = 0;
    await runProtocolConformance({
      ...BASE,
      toolCallProbe: { toolName: "weather" },
      missingNameHeaderErrorCodeProbe: { toolName: "hello" },
    });
    expect(configs[0]).toMatchObject({
      fixtures: { toolCalls: [{ toolName: "weather" }] },
      missingNameHeaderErrorCodeProbe: { toolName: "hello" },
    });
  });

  it("sends the progress check's tool as its own probe, not as a fixture", async () => {
    configs.length = 0;
    await runProtocolConformance({
      ...BASE,
      progressProbe: { toolName: "count-up", arguments: { steps: 3 } },
    });
    expect(configs[0]).toMatchObject({
      progressProbe: { toolName: "count-up", arguments: { steps: 3 } },
    });
    expect(configs[0]).not.toHaveProperty("fixtures");
  });

  it("sends no fixtures when no tool is named", async () => {
    configs.length = 0;
    await runProtocolConformance(BASE);
    expect(configs[0]).not.toHaveProperty("fixtures");
  });
});

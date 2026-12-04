import { describe, expect, it } from "vitest";
import type { MCPServerConfig, MrtrInputCollector } from "@mcpjam/sdk";
import { withMrtrCollectorSupport } from "../managed-mrtr-support.js";

describe("managed MRTR collector support", () => {
  const config: MCPServerConfig = {
    transportType: "http",
    url: "https://mcp.example.test/mcp",
  };
  const collector: MrtrInputCollector = async () => ({});
  const modernClientCapabilities = { elicitation: { form: {}, url: {} } };

  it("marks only servers without an installed collector unsupported", () => {
    const mixed = [
      withMrtrCollectorSupport(config, collector, modernClientCapabilities),
      withMrtrCollectorSupport(config, undefined, modernClientCapabilities),
    ];

    expect(mixed[0]?.supportsMrtr).toBeUndefined();
    expect(mixed[0]?.modernClientCapabilities).toEqual(
      modernClientCapabilities,
    );
    expect(mixed[1]?.supportsMrtr).toBe(false);
    expect(mixed[1]?.modernClientCapabilities).toBeUndefined();
  });

  it("preserves explicit opt-outs and leaves unscoped configs unchanged", () => {
    expect(
      withMrtrCollectorSupport(
        { ...config, supportsMrtr: false },
        collector,
        modernClientCapabilities,
      ).supportsMrtr,
    ).toBe(false);
    expect(
      withMrtrCollectorSupport(
        { ...config, supportsMrtr: false },
        collector,
        modernClientCapabilities,
      ).modernClientCapabilities,
    ).toBeUndefined();
    expect(
      withMrtrCollectorSupport(
        { ...config, supportsMrtr: true },
        undefined,
      ).supportsMrtr,
    ).toBe(false);
  });
});

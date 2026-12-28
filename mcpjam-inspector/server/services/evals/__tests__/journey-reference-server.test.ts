import { MCPClientManager } from "@mcpjam/sdk";
import { expect, it, vi } from "vitest";
import {
  bindJourneyReferenceServer,
  journeyReferenceVersion,
  JOURNEY_REFERENCE_VERSION,
} from "../journey-reference-server.js";

const url = "https://journey-reference.mcpjam.invalid/mcp";

it("discovers and calls the versioned reference through the MCP client", async () => {
  const outbound = vi.fn<typeof fetch>();
  const manager = new MCPClientManager({}, { baseFetch: outbound });
  try {
    for (const id of ["source", "round"]) {
      const config = bindJourneyReferenceServer(
        { url },
        JOURNEY_REFERENCE_VERSION,
      );
      expect(journeyReferenceVersion({ ...config })).toBe(
        JOURNEY_REFERENCE_VERSION,
      );
      await manager.connectToServer(id, config);
      const result = await manager.listTools(id);
      expect(result.tools.map(({ name }) => name)).toEqual(["echo", "add"]);
      expect(
        await manager.executeTool(id, "echo", { message: "frozen v1" }),
      ).toMatchObject({
        content: [{ type: "text", text: "echo: frozen v1" }],
      });
    }
    expect(outbound).not.toHaveBeenCalled();
  } finally {
    await manager.disconnectAllServers();
  }
});

it("refuses unknown versions, external addresses, and credentials", async () => {
  expect(() => bindJourneyReferenceServer({ url }, "other")).toThrow();
  expect(() =>
    bindJourneyReferenceServer(
      { url: "https://example.com/mcp" },
      JOURNEY_REFERENCE_VERSION,
    ),
  ).toThrow();
  const config = bindJourneyReferenceServer({ url }, JOURNEY_REFERENCE_VERSION);
  expect((await config.baseFetch?.("https://example.com/mcp"))?.status).toBe(
    403,
  );
  expect(
    (await config.baseFetch?.(url, { headers: { authorization: "example" } }))
      ?.status,
  ).toBe(403);
});

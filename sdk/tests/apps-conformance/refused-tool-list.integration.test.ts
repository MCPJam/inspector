import { afterEach, describe, expect, it } from "vitest";
import { MCPAppsConformanceTest } from "../../src/apps-conformance/index.js";
import type {
  MCPAppsCheckId,
  MCPAppsConformanceResult,
} from "../../src/apps-conformance/index.js";
import type { RpcLogEvent } from "../../src/mcp-client-manager/index.js";
import {
  type RawToolList,
  rawUiTool,
  serveRawAppsFixture,
} from "../support/raw-apps-fixture.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
});

async function runApps(
  toolsListResult: RawToolList,
  extra: Record<string, unknown> = {}
): Promise<MCPAppsConformanceResult> {
  const fixture = await serveRawAppsFixture(toolsListResult);
  closers.push(() => fixture.close());
  return new MCPAppsConformanceTest({
    url: fixture.url,
    protocolVersion: "2025-11-25",
    timeout: 8_000,
    __suppressTelemetry: true,
    ...extra,
  } as never).run();
}

const verdict = (result: MCPAppsConformanceResult, id: MCPAppsCheckId) => {
  const check = result.checks.find((entry) => entry.id === id);
  return check?.status === "skipped" ? check.skipReason : check?.status;
};

describe("Apps discovery after the client refuses a tool entry", () => {
  it.each([
    { label: "missing", schema: undefined },
    { label: "null", schema: null },
    { label: "an array", schema: [] },
  ])("grades UI metadata when inputSchema is $label", async ({ schema }) => {
    const { inputSchema: _valid, ...tool } = rawUiTool();
    const result = await runApps({
      tools: [
        { name: "plain", inputSchema: { type: "object" } },
        schema === undefined ? tool : { ...tool, inputSchema: schema },
      ],
    });

    expect(verdict(result, "ui-tools-present")).toBe("passed");
    expect(verdict(result, "ui-tool-metadata-valid")).toBe("passed");
    expect(result.discovery.uiToolCount).toBe(1);
  });

  it("discovers the UI tool when a different tool has no inputSchema", async () => {
    const result = await runApps({ tools: [{ name: "plain" }, rawUiTool()] });

    expect(verdict(result, "ui-tool-metadata-valid")).toBe("passed");
    expect(verdict(result, "ui-tools-present")).toBe("passed");
  });

  it("keeps the first page's UI tool when the second page has a malformed tool", async () => {
    const result = await runApps((cursor) =>
      cursor === "second"
        ? { tools: [{ name: "plain", inputSchema: null }] }
        : { tools: [rawUiTool()], nextCursor: "second" }
    );

    expect(result.discovery.toolCount).toBe(2);
    expect(result.discovery.uiToolCount).toBe(1);
    expect(verdict(result, "ui-tools-present")).toBe("passed");
  });

  it("reports incomplete when a refused page points to an unread page", async () => {
    const result = await runApps((cursor) => {
      if (!cursor) return { tools: [rawUiTool()], nextCursor: "second" };
      if (cursor === "second")
        return { tools: [{ name: "plain" }], nextCursor: "third" };
      return { tools: [rawUiTool("last")] };
    });

    expect(result.outcome).toBe("incomplete");
    expect(verdict(result, "ui-tools-present")).toBe("passed");
    expect(verdict(result, "ui-tool-metadata-valid")).toBe("could-not-run");
    expect(verdict(result, "ui-resources-readable")).toBe("could-not-run");
    expect(verdict(result, "ui-listed-resources-valid")).toBe("passed");
  });

  it("still reports tools/list as failed when the refusal is not about a tool entry", async () => {
    const result = await runApps({ tools: "not a list" });

    expect(verdict(result, "ui-tools-present")).toBe("failed");
    expect(
      result.checks.find((entry) => entry.id === "ui-tools-present")?.error
        ?.message
    ).toContain("tools/list failed");
  });

  it("still hands every message to the caller's rpcLogger", async () => {
    const events: RpcLogEvent[] = [];
    const { inputSchema: _valid, ...tool } = rawUiTool();
    await runApps(
      { tools: [tool] },
      { rpcLogger: (event: RpcLogEvent) => events.push(event) }
    );

    expect(
      events.some(
        (event) =>
          event.direction !== "send" &&
          JSON.stringify(event.message).includes('"show_chart"')
      )
    ).toBe(true);
  });
});

/**
 * A `tools/list` the MCP client refuses because of a malformed tool entry is
 * still graded (catalog A3.F1). The client rejects the whole list when one
 * tool's `inputSchema` is missing, `null` or an array, so before this the
 * suite never saw the tools: A1 failed with "tools/list failed" and A3 could
 * not run. The raw answer is on the wire, and that is what is graded.
 *
 * 2025-11-25 schema.ts: a `Tool`'s `inputSchema` is required, and it is an
 * object with `type: "object"`.
 */

import { afterEach, describe, expect, it } from "vitest";
import { MCPAppsConformanceTest } from "../../src/apps-conformance/index.js";
import type {
  MCPAppsCheckId,
  MCPAppsConformanceResult,
} from "../../src/apps-conformance/index.js";
import type { RpcLogEvent } from "../../src/mcp-client-manager/index.js";
import {
  rawUiTool,
  serveRawAppsFixture,
} from "../support/raw-apps-fixture.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
});

async function runApps(
  toolsListResult: Record<string, unknown>,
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

const violations = (result: MCPAppsConformanceResult, id: MCPAppsCheckId) =>
  JSON.stringify(result.checks.find((entry) => entry.id === id)?.details ?? {});

describe("a tools/list the client refuses for a tool's inputSchema (A3.F1)", () => {
  it.each([
    ["no inputSchema", undefined, "Tool show_chart is missing inputSchema"],
    ["a null inputSchema", null, "Tool show_chart is missing inputSchema"],
    ["an array inputSchema", [], "Tool show_chart inputSchema MUST be a JSON Schema object, got array"],
  ])("fails a UI tool with %s, and grades the other tool checks", async (_label, schema, said) => {
    const { inputSchema: _valid, ...tool } = rawUiTool();
    const result = await runApps({
      tools: [
        { name: "plain", inputSchema: { type: "object" } },
        schema === undefined ? tool : { ...tool, inputSchema: schema },
      ],
    });

    expect(verdict(result, "ui-tool-input-schema-valid")).toBe("failed");
    expect(violations(result, "ui-tool-input-schema-valid")).toContain(said);
    // The tools were on the wire, so the other tool checks grade them.
    expect(verdict(result, "ui-tools-present")).toBe("passed");
    expect(verdict(result, "ui-tool-metadata-valid")).toBe("passed");
    expect(result.discovery.uiToolCount).toBe(1);
  });

  it("fails when A3 runs alone", async () => {
    const { inputSchema: _valid, ...tool } = rawUiTool();
    const result = await runApps(
      { tools: [tool] },
      { checkIds: ["ui-tool-input-schema-valid"] }
    );

    expect(verdict(result, "ui-tool-input-schema-valid")).toBe("failed");
  });

  it("passes A3 when the refused tool is not a UI tool", async () => {
    // A non-UI tool without inputSchema is a core schema defect: the protocol
    // suite's, not an MCP Apps one.
    const result = await runApps({ tools: [{ name: "plain" }, rawUiTool()] });

    expect(verdict(result, "ui-tool-input-schema-valid")).toBe("passed");
    expect(verdict(result, "ui-tools-present")).toBe("passed");
  });

  it("still reports tools/list as failed when the refusal is not about a tool entry", async () => {
    const result = await runApps({ tools: "not a list" });

    expect(verdict(result, "ui-tools-present")).toBe("failed");
    expect(result.checks.find((entry) => entry.id === "ui-tools-present")?.error?.message).toContain(
      "tools/list failed"
    );
  });

  it("still hands every message to the caller's rpcLogger", async () => {
    const events: RpcLogEvent[] = [];
    const { inputSchema: _valid, ...tool } = rawUiTool();
    await runApps({ tools: [tool] }, { rpcLogger: (event: RpcLogEvent) => events.push(event) });

    expect(
      events.some(
        (event) =>
          event.direction !== "send" &&
          JSON.stringify(event.message).includes('"show_chart"')
      )
    ).toBe(true);
  });
});

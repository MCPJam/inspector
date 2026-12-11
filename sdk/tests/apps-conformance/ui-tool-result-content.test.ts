import http from "node:http";
import type { AddressInfo } from "node:net";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { afterEach, describe, expect, it } from "vitest";
import { gradeMCPApps } from "../../src/apps-conformance/grading.js";
import {
  MCP_APPS_CHECK_IDS,
  MCPAppsConformanceTest,
  type MCPAppsConformanceResult,
} from "../../src/apps-conformance/index.js";
import {
  UI_TOOL_RESULT_CONTENT_CHECK,
  gradeUiToolResultContent,
  type UiToolCallOutcome,
} from "../../src/apps-conformance/ui-tool-result-content.js";
import { appsVerdict } from "../../src/apps-conformance/unscored.js";
import { normalizeMCPAppsConformanceConfig } from "../../src/apps-conformance/validation.js";
import { NEW_MCP_APPS_CHECK_IDS } from "../../src/conformance-new-checks.js";
import { scoreFromAppsResult } from "../../src/conformance-score.js";
import { MCPAuthError } from "../../src/mcp-client-manager/errors.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";
import {
  rawUiTool,
  serveRawAppsFixture,
  type RawAppsFixtureOptions,
} from "../support/raw-apps-fixture.js";

const ID = UI_TOOL_RESULT_CONTENT_CHECK;
const TEXT = [{ type: "text", text: "Hello, world!" }];
const UI_TOOL = "show_chart";
const PLAIN_TOOL = { name: "plain", inputSchema: { type: "object" } };

const grade = (
  outcomes: UiToolCallOutcome[],
  fixtures = [{ toolName: UI_TOOL }],
  uiToolNames = [UI_TOOL],
) => gradeUiToolResultContent({ uiToolNames, fixtures, outcomes });

const verdict = (check: { status: string; skipReason?: string } | undefined) =>
  check?.status === "skipped" ? check.skipReason : check?.status;

describe("ui-tool-result-content-present: grading", () => {
  it("P1: passes when the UI tool returns one content item", () => {
    const check = grade([{ toolName: UI_TOOL, result: { content: TEXT } }]);
    expect(check.status).toBe("passed");
    expect(check.details).toEqual({
      checkedTools: [{ toolName: UI_TOOL, contentItems: 1 }],
    });
  });

  it("F1: fails when the UI tool returns content: []", () => {
    const check = grade([
      {
        toolName: UI_TOOL,
        result: { content: [], structuredContent: { greeting: "hi" } },
      },
    ]);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("returned an empty content array");
  });

  it("F2: fails when the UI tool's result has no content field", () => {
    const check = grade([
      { toolName: UI_TOOL, result: { structuredContent: { greeting: "hi" } } },
    ]);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("returned a result with no content");
  });

  it("fails when content is not an array", () => {
    const check = grade([{ toolName: UI_TOOL, result: { content: "hello" } }]);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("content that is not an array");
  });

  it("S1: does not apply when the server has no UI tool", () => {
    const check = grade([], [{ toolName: "plain" }], []);
    expect(verdict(check)).toBe("not-applicable");
  });

  it("S1: does not apply when no tool is named", () => {
    const check = grade([], []);
    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain("No tool call was given");
    expect(check.details).toEqual({ uiTools: [UI_TOOL] });
  });

  it("W1: could not run when tools/list was refused for login", () => {
    const check = gradeUiToolResultContent({
      uiToolNames: [],
      toolsError: new MCPAuthError("Unauthorized", 401),
      credentials: { accessToken: "token" },
      fixtures: [{ toolName: UI_TOOL }],
      outcomes: [],
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details).toMatchObject({ missingInput: "login" });
  });

  it("W1: could not run when the tool call was refused for login", () => {
    const check = grade([
      { toolName: UI_TOOL, error: new MCPAuthError("Unauthorized", 401) },
    ]);
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details).toMatchObject({ missingInput: "login" });
  });

  it("fails on an empty result even when another UI tool's call was refused for login", () => {
    for (const outcomes of [
      [
        { toolName: UI_TOOL, error: new MCPAuthError("Unauthorized", 401) },
        { toolName: "other", result: { content: [] } },
      ],
      [
        { toolName: "other", result: { content: [] } },
        { toolName: UI_TOOL, error: new MCPAuthError("Unauthorized", 401) },
      ],
    ]) {
      const check = grade(
        outcomes,
        [{ toolName: UI_TOOL }, { toolName: "other" }],
        [UI_TOOL, "other"],
      );
      expect(check.status).toBe("failed");
      expect(check.error?.message).toBe(
        "Tool other returned an empty content array. A UI tool must still return at least one content item.",
      );
    }
  });

  it("W1: could not run, not passed, when one UI tool passes and another is refused for login", () => {
    const check = grade(
      [
        { toolName: "other", result: { content: TEXT } },
        { toolName: UI_TOOL, error: new MCPAuthError("Unauthorized", 401) },
      ],
      [{ toolName: UI_TOOL }, { toolName: "other" }],
      [UI_TOOL, "other"],
    );
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details).toMatchObject({ missingInput: "login" });
  });

  it("W2: could not run, never passes, when the named tool is not a UI tool", () => {
    const check = grade([], [{ toolName: "plain" }]);
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toBe(
      '"plain" is not a UI tool on this server, so no UI tool\'s result was seen. Pick a tool that links a UI resource: "show_chart".',
    );
    // Not a setup gap: the UI tool's result went unseen.
    expect(check.details).not.toHaveProperty("missingInput");
  });

  it("W2: a tool the server does not list is not a UI tool either", () => {
    expect(verdict(grade([], [{ toolName: "gone" }]))).toBe("could-not-run");
  });

  it("grades the UI tool and names the other tool when both are given", () => {
    const check = grade(
      [{ toolName: UI_TOOL, result: { content: TEXT } }],
      [{ toolName: "plain" }, { toolName: UI_TOOL }],
    );
    expect(check.status).toBe("passed");
    expect(check.details).toMatchObject({ notUiTools: ["plain"] });
  });

  it("could not run when the call fails, returns an error result, or asks for input", () => {
    for (const outcome of [
      { toolName: UI_TOOL, error: new Error("Invalid params") },
      { toolName: UI_TOOL, result: { content: TEXT, isError: true } },
      { toolName: UI_TOOL, result: { resultType: "input_required" } },
      { toolName: UI_TOOL, result: undefined },
    ]) {
      expect(verdict(grade([outcome]))).toBe("could-not-run");
    }
  });

  it("fails on one empty result even when another call could not run", () => {
    const check = grade(
      [
        { toolName: UI_TOOL, error: new Error("boom") },
        { toolName: "other", result: { content: [] } },
      ],
      [{ toolName: UI_TOOL }, { toolName: "other" }],
      [UI_TOOL, "other"],
    );
    expect(check.status).toBe("failed");
  });

  it("is graded by gradeMCPApps only when picked", () => {
    const base = {
      tools: [rawUiTool()] as never,
      resources: [],
      readOutcomes: [],
      toolCallFixtures: [{ toolName: UI_TOOL }],
      uiToolCalls: [{ toolName: UI_TOOL, result: { content: TEXT } }],
    };
    expect(
      gradeMCPApps(base).checks.map((check) => check.id),
    ).not.toContain(ID);
    expect(
      gradeMCPApps({ ...base, checkIds: [ID] }).checks.map((check) => [
        check.id,
        check.status,
      ]),
    ).toEqual([[ID, "passed"]]);
  });
});

describe("ui-tool-result-content-present: config", () => {
  it("is a new check, outside the main Apps list", () => {
    expect(NEW_MCP_APPS_CHECK_IDS).toContain(ID);
    expect(MCP_APPS_CHECK_IDS as readonly string[]).not.toContain(ID);
  });

  it("is refused by id without the new-checks input", () => {
    expect(
      () => new MCPAppsConformanceTest({ command: "echo", checkIds: [ID] }),
    ).toThrow(`Unknown MCP Apps conformance check id: ${ID}`);
    expect(
      normalizeMCPAppsConformanceConfig({
        command: "echo",
        checkIds: [ID],
        __newChecks: true,
      }).checkIds,
    ).toEqual([ID]);
  });

  it("trims tool names and keeps arguments", () => {
    expect(
      normalizeMCPAppsConformanceConfig({
        command: "echo",
        fixtures: {
          toolCalls: [
            { toolName: " hello-app " },
            { toolName: "chart", arguments: { range: "1d" } },
          ],
        },
      }).fixtures,
    ).toEqual({
      toolCalls: [
        { toolName: "hello-app" },
        { toolName: "chart", arguments: { range: "1d" } },
      ],
    });
    expect(
      normalizeMCPAppsConformanceConfig({ command: "echo" }).fixtures,
    ).toEqual({ toolCalls: [] });
  });

  it("refuses a blank tool name and arguments that are not an object", () => {
    expect(() =>
      normalizeMCPAppsConformanceConfig({
        command: "echo",
        fixtures: { toolCalls: [{ toolName: "  " }] },
      }),
    ).toThrow("fixtures.toolCalls[0] requires a non-empty toolName");
    expect(() =>
      normalizeMCPAppsConformanceConfig({
        command: "echo",
        fixtures: { toolCalls: [{ toolName: "a", arguments: [] as never }] },
      }),
    ).toThrow("fixtures.toolCalls[0].arguments must be an object");
  });
});

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0)) await close().catch(() => {});
});

async function runRaw(
  options: RawAppsFixtureOptions,
  config: Record<string, unknown> = {},
  tools: Record<string, unknown>[] = [PLAIN_TOOL, rawUiTool()],
): Promise<MCPAppsConformanceResult> {
  const fixture = await serveRawAppsFixture({ tools }, {}, options);
  closers.push(() => fixture.close());
  return new MCPAppsConformanceTest({
    url: fixture.url,
    protocolVersion: "2025-11-25",
    timeout: 8_000,
    __suppressTelemetry: true,
    __newChecks: true,
    checkIds: [ID],
    fixtures: { toolCalls: [{ toolName: UI_TOOL }] },
    ...config,
  } as never).run();
}

const only = (result: MCPAppsConformanceResult) => {
  expect(result.checks.map((check) => check.id)).toEqual([ID]);
  return result.checks[0];
};

describe("ui-tool-result-content-present: on the wire", () => {
  it("P1: calls the named UI tool once with its arguments and passes", async () => {
    const calls: RawAppsFixtureOptions["calls"] = [];
    const result = await runRaw(
      { callTool: () => ({ content: TEXT }), calls },
      {
        fixtures: {
          toolCalls: [{ toolName: UI_TOOL, arguments: { range: "1d" } }],
        },
      },
    );
    expect(only(result).status).toBe("passed");
    expect(calls).toEqual([{ name: UI_TOOL, arguments: { range: "1d" } }]);
    // Unscored: a run of only this check has no verdict and no score.
    expect(result.outcome).toBe("incomplete");
    expect(result.profile).toEqual({ pendingCheckIds: [ID] });
    expect(scoreFromAppsResult(result)).toMatchObject({
      score: null,
      applicable: 0,
      passed: 0,
      failed: 0,
      pending: 1,
    });
  });

  it("F1: fails on content: []", async () => {
    const result = await runRaw({
      callTool: () => ({ content: [], structuredContent: { greeting: "hi" } }),
    });
    expect(only(result).status).toBe("failed");
    expect(only(result).error?.message).toContain("empty content array");
    expect(result.passed).toBe(false);
    expect(result.outcome).toBe("incomplete");
    expect(result.summary).toBe(
      "0/0 checks passed, 0 failed, 0 could not run, 0 not applicable, 1 pending (unscored new checks)",
    );
    expect(scoreFromAppsResult(result)).toMatchObject({
      score: null,
      failed: 0,
      pending: 1,
    });
  });

  it("F2: fails on a result with no content field, read from the wire", async () => {
    const result = await runRaw({
      callTool: () => ({ structuredContent: { greeting: "hi" } }),
    });
    expect(only(result).status).toBe("failed");
    expect(only(result).error?.message).toContain("no content");
  });

  it("S1: skips and calls nothing when the server has no UI tool", async () => {
    const calls: RawAppsFixtureOptions["calls"] = [];
    const result = await runRaw(
      { callTool: () => ({ content: TEXT }), calls },
      { fixtures: { toolCalls: [{ toolName: "plain" }] } },
      [PLAIN_TOOL],
    );
    expect(verdict(only(result))).toBe("not-applicable");
    expect(calls).toEqual([]);
  });

  it("S1: skips and calls nothing when no tool is named", async () => {
    const calls: RawAppsFixtureOptions["calls"] = [];
    const result = await runRaw(
      { callTool: () => ({ content: TEXT }), calls },
      { fixtures: undefined },
    );
    expect(verdict(only(result))).toBe("not-applicable");
    expect(calls).toEqual([]);
  });

  it("W1: could not run when the tool call answers 401", async () => {
    const result = await runRaw({ callToolStatus: 401 });
    expect(verdict(only(result))).toBe("could-not-run");
    expect(only(result).details).toMatchObject({ missingInput: "login" });
    expect(result.outcome).toBe("incomplete");
  });

  it("W2: could not run and does not call a named tool that is not a UI tool", async () => {
    const calls: RawAppsFixtureOptions["calls"] = [];
    const result = await runRaw(
      { callTool: () => ({ content: TEXT }), calls },
      { fixtures: { toolCalls: [{ toolName: "plain" }] } },
    );
    expect(verdict(only(result))).toBe("could-not-run");
    expect(only(result).error?.message).toContain('"plain" is not a UI tool');
    expect(calls).toEqual([]);
    expect(result.passed).toBe(false);
  });

  it("could not run when the server answers the call with a JSON-RPC error", async () => {
    const result = await runRaw({ callTool: () => undefined });
    expect(verdict(only(result))).toBe("could-not-run");
    expect(only(result).error?.message).toContain(`Calling "${UI_TOOL}" failed`);
  });

  it("leaves the check out of a default run and calls no tool", async () => {
    const calls: RawAppsFixtureOptions["calls"] = [];
    const result = await runRaw(
      { callTool: () => ({ content: TEXT }), calls },
      { __newChecks: undefined, checkIds: undefined },
    );
    expect(result.checks.map((check) => check.id)).toEqual([
      ...MCP_APPS_CHECK_IDS,
    ]);
    expect(calls).toEqual([]);
  });

  it("runs with the other checks when new checks are on", async () => {
    const result = await runRaw(
      { callTool: () => ({ content: TEXT }) },
      { checkIds: undefined },
    );
    expect(result.checks.map((check) => check.id)).toEqual([
      ...MCP_APPS_CHECK_IDS,
      ID,
    ]);
    expect(result.checks.at(-1)?.status).toBe("passed");
    expect(result.categorySummary.tools.total).toBe(2);
    expect(result.profile).toEqual({ pendingCheckIds: [ID] });
    expect(scoreFromAppsResult(result).pending).toBe(1);
  });

  it("a failing new check does not change the verdict or the score of the other checks", async () => {
    const config = { checkIds: undefined };
    const failing = await runRaw({ callTool: () => ({ content: [] }) }, config);
    const without = await runRaw(
      { callTool: () => ({ content: [] }) },
      { ...config, __newChecks: undefined },
    );
    expect(failing.checks.at(-1)).toMatchObject({ id: ID, status: "failed" });
    expect(failing.outcome).toBe(without.outcome);
    expect(without.profile).toBeUndefined();
    expect(without.summary).not.toContain("pending");
    const score = scoreFromAppsResult(failing);
    const base = scoreFromAppsResult(without);
    expect(score).toEqual({ ...base, pending: 1 });
  });
});

describe("new Apps checks are unscored", () => {
  const scoredPass = { id: "ui-tools-present", status: "passed" as const };
  const newFail = { id: "some-new-check", status: "failed" as const };

  it("every id in NEW_MCP_APPS_CHECK_IDS is left out, by default", () => {
    for (const id of NEW_MCP_APPS_CHECK_IDS) {
      const verdict = appsVerdict([scoredPass, { id, status: "failed" }]);
      expect(verdict.outcome).toBe("passed");
      expect(verdict.profile).toEqual({ pendingCheckIds: [id] });
    }
  });

  it("a new check cannot fail or pass the run", () => {
    expect(appsVerdict([scoredPass, newFail], [newFail.id])).toMatchObject({
      passed: true,
      outcome: "passed",
      summary:
        "1/1 checks passed, 0 failed, 0 could not run, 0 not applicable, 1 pending (unscored new checks)",
    });
    const onlyNew = appsVerdict(
      [{ id: newFail.id, status: "passed" }],
      [newFail.id],
    );
    expect(onlyNew.passed).toBe(false);
    expect(onlyNew.outcome).toBe("incomplete");
    expect(onlyNew.incompleteReason).toContain("new and unscored");
  });

  it("a run with no new check keeps its result as it was", () => {
    const verdict = appsVerdict([
      scoredPass,
      { id: "ui-resources-readable", status: "failed" },
    ]);
    expect(verdict).toEqual({
      passed: false,
      outcome: "failed",
      summary: "1/2 checks passed, 1 failed, 0 could not run, 0 not applicable",
    });
  });
});

describe("ui-tool-result-content-present: 2025-11-25 and 2026-07-28 clients", () => {
  it.each(["2025-11-25", "2026-07-28"] as const)(
    "passes on a UI tool and warns on a plain tool on %s",
    async (version) => {
      const server = http.createServer(
        toNodeHandler(createFixtureHandler({ apps: true })),
      );
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      closers.push(
        () => new Promise<void>((resolve) => server.close(() => resolve())),
      );
      const { port } = server.address() as AddressInfo;
      const run = (toolName: string, args?: Record<string, unknown>) =>
        new MCPAppsConformanceTest({
          url: `http://127.0.0.1:${port}/mcp`,
          mcpProtocolVersion: version,
          timeout: 10_000,
          __suppressTelemetry: true,
          __newChecks: true,
          checkIds: [ID],
          fixtures: { toolCalls: [{ toolName, arguments: args }] },
        }).run();

      expect(only(await run("show-widget")).status).toBe("passed");
      expect(only(await run("show-widget-flat")).status).toBe("passed");
      expect(verdict(only(await run("echo", { message: "hi" })))).toBe(
        "could-not-run",
      );
    },
  );
});

import { describe, expect, it, vi } from "vitest";

// The real lists are empty until the first new check lands, so this file
// gives them test-only ids. Nothing outside this file sees them.
vi.mock("../src/conformance-new-check-ids.js", () => ({
  NEW_MCP_CHECK_IDS: ["test-new-protocol-check"],
  NEW_MCP_TASKS_CHECK_IDS: ["test-new-tasks-check"],
  NEW_MCP_TASKS_TOOL_CHECK_IDS: [],
  NEW_MCP_APPS_CHECK_IDS: ["test-new-apps-check"],
  NEW_OAUTH_CHECK_IDS: ["test-new-oauth-check"],
}));

import {
  CONFORMANCE_NEW_CHECKS_FLAG,
  isNewCheckId,
  isVisibleCheckId,
  visibleCheckIds,
  visibleMcpAppsCheckIds,
  visibleMcpCheckIds,
  visibleMcpTasksCheckIds,
  withoutHiddenCheckIds,
} from "../src/conformance-new-checks.js";
import { MCP_APPS_CHECK_IDS } from "../src/apps-conformance/types.js";
import { normalizeMCPAppsConformanceConfig } from "../src/apps-conformance/validation.js";
import { MCP_CHECK_IDS } from "../src/mcp-conformance/types.js";
import { normalizeMCPConformanceConfig } from "../src/mcp-conformance/validation.js";
import { planTasksConformance } from "../src/tasks-conformance/plan.js";
import { MCP_TASKS_CHECK_IDS } from "../src/tasks-conformance/types.js";
import { normalizeMCPTasksConformanceConfig } from "../src/tasks-conformance/validation.js";

const SERVER = { url: "https://example.com/mcp" };

describe("new-check helpers", () => {
  it("names the flag hosts resolve", () => {
    expect(CONFORMANCE_NEW_CHECKS_FLAG).toBe("conformance-new-checks");
  });

  it("adds the new list only when new checks are on", () => {
    expect(visibleCheckIds(["a"], ["n"], true)).toEqual(["a", "n"]);
    expect(visibleCheckIds(["a"], ["n"], false)).toEqual(["a"]);
    expect(visibleCheckIds(["a"], ["n"], undefined)).toEqual(["a"]);
  });

  it("treats a new id as unknown while off", () => {
    expect(isVisibleCheckId("a", ["a"], ["n"], false)).toBe(true);
    expect(isVisibleCheckId("n", ["a"], ["n"], false)).toBe(false);
    expect(isVisibleCheckId("n", ["a"], ["n"], undefined)).toBe(false);
    expect(isVisibleCheckId("n", ["a"], ["n"], true)).toBe(true);
    expect(isVisibleCheckId("typo", ["a"], ["n"], true)).toBe(false);
  });

  it("drops new ids from a list while off", () => {
    expect(withoutHiddenCheckIds(["a", "n"], ["n"], false)).toEqual(["a"]);
    expect(withoutHiddenCheckIds(["a", "n"], ["n"], undefined)).toEqual(["a"]);
    expect(withoutHiddenCheckIds(["a", "n"], ["n"], true)).toEqual(["a", "n"]);
  });

  it("finds a new id in one list or in every suite", () => {
    expect(isNewCheckId("n", ["n"])).toBe(true);
    expect(isNewCheckId("a", ["n"])).toBe(false);
    expect(isNewCheckId("test-new-oauth-check")).toBe(true);
    expect(isNewCheckId(MCP_CHECK_IDS[0])).toBe(false);
  });

  it("lists each suite's ids with and without the new ones", () => {
    expect(visibleMcpCheckIds(false)).toEqual([...MCP_CHECK_IDS]);
    expect(visibleMcpCheckIds(true)).toEqual([
      ...MCP_CHECK_IDS,
      "test-new-protocol-check",
    ]);
    expect(visibleMcpTasksCheckIds(undefined)).toEqual([
      ...MCP_TASKS_CHECK_IDS,
    ]);
    expect(visibleMcpTasksCheckIds(true)).toContain("test-new-tasks-check");
    expect(visibleMcpAppsCheckIds(false)).toEqual([...MCP_APPS_CHECK_IDS]);
    expect(visibleMcpAppsCheckIds(true)).toContain("test-new-apps-check");
  });
});

describe("protocol suite gate", () => {
  const SERVER = { serverUrl: "https://example.com/mcp" };
  const checkIds = ["test-new-protocol-check"] as never;

  it("refuses a new id by name while off, like a typo", () => {
    expect(() =>
      normalizeMCPConformanceConfig({ ...SERVER, checkIds })
    ).toThrow("Unknown MCP conformance check id: test-new-protocol-check");
    expect(() =>
      normalizeMCPConformanceConfig({
        ...SERVER,
        checkIds,
        __newChecks: false,
      })
    ).toThrow("Unknown MCP conformance check id: test-new-protocol-check");
  });

  it("accepts a new id when on", () => {
    const config = normalizeMCPConformanceConfig({
      ...SERVER,
      checkIds,
      __newChecks: true,
    });
    expect(config.checkIds).toEqual(["test-new-protocol-check"]);
    expect(config.newChecks).toBe(true);
  });

  it("is off unless a host says otherwise", () => {
    expect(normalizeMCPConformanceConfig(SERVER).newChecks).toBe(false);
  });
});

describe("tasks suite gate", () => {
  const checkIds = ["test-new-tasks-check"] as never;

  it("refuses a new id by name while off", () => {
    expect(() =>
      normalizeMCPTasksConformanceConfig({ ...SERVER, checkIds })
    ).toThrow(/test-new-tasks-check/);
  });

  it("accepts a new id when on", () => {
    const config = normalizeMCPTasksConformanceConfig({
      ...SERVER,
      checkIds,
      __newChecks: true,
    });
    expect(config.checkIds).toEqual(["test-new-tasks-check"]);
    expect(config.newChecks).toBe(true);
  });

  it("refuses a new id in a plan while off", () => {
    expect(() => planTasksConformance({ checkIds })).toThrow(
      /test-new-tasks-check/
    );
  });
});

describe("apps suite gate", () => {
  const checkIds = ["test-new-apps-check"] as never;

  it("refuses a new id by name while off", () => {
    expect(() =>
      normalizeMCPAppsConformanceConfig({ ...SERVER, checkIds })
    ).toThrow(/test-new-apps-check/);
  });

  it("accepts a new id when on", () => {
    const config = normalizeMCPAppsConformanceConfig({
      ...SERVER,
      checkIds,
      __newChecks: true,
    });
    expect(config.checkIds).toEqual(["test-new-apps-check"]);
    expect(config.newChecks).toBe(true);
  });
});

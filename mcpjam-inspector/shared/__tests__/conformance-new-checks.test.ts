import { describe, expect, it, vi } from "vitest";

// The real lists are empty until the first check lands behind the flag, so
// this file gives them test-only ids. Nothing outside this file sees them.
vi.mock("../../../sdk/src/conformance-new-check-ids", () => ({
  NEW_MCP_CHECK_IDS: ["test-new-protocol-check"],
  NEW_MCP_TASKS_CHECK_IDS: [
    "test-new-tasks-check",
    "test-new-tasks-tool-check",
  ],
  NEW_MCP_TASKS_TOOL_CHECK_IDS: ["test-new-tasks-tool-check"],
  NEW_MCP_APPS_CHECK_IDS: ["test-new-apps-check"],
  NEW_OAUTH_CHECK_IDS: ["test-new-oauth-check"],
}));

import {
  MCP_APPS_CHECK_IDS,
  MCP_CHECK_IDS,
  MCP_TASKS_CHECK_IDS,
  MCP_TASKS_TOOL_CHECK_IDS,
} from "@mcpjam/sdk/browser";
import {
  NEW_CHECKS_FLAG,
  hiddenCheckKey,
  isHiddenCheckId,
  shownTasksToolCheckIds,
  withoutHiddenChecks,
} from "../conformance-new-checks";
import { promptOverridesForRun } from "../conformance-prompt-overrides";
import {
  TASK_ANSWERS_CHECK,
  conformanceSuiteConfigs,
  protocolRunOptions,
  runnableSelection,
  storedSelection,
  tasksRunOptions,
  withoutTaskAnswersCheck,
  type ConformanceProbes,
  type ConformanceSelection,
} from "../conformance-settings";
import { CLIENT_FEATURE_FLAG_KEYS } from "../client-feature-flags";

const PROTOCOL = MCP_CHECK_IDS[0];
const APPS = MCP_APPS_CHECK_IDS[0];
const TASKS = MCP_TASKS_CHECK_IDS[0];

/** Picks saved while the flag was on: one main and one new check per suite. */
const SAVED = {
  protocol: [PROTOCOL, "test-new-protocol-check"],
  apps: [APPS, "test-new-apps-check"],
  tasks: [TASKS, "test-new-tasks-check", "test-new-tasks-tool-check"],
} as ConformanceSelection;

const PROBES = {
  tasksProbe: { toolName: "suite-tool" },
  tasksOverrides: {
    "test-new-tasks-tool-check": { toolName: "new-check-tool" },
  },
  promptOverrides: {
    "test-new-protocol-check": { promptName: "new-check-prompt" },
  },
} as ConformanceProbes;

describe("the flag key", () => {
  it("is the SDK's key and reaches the browser", () => {
    expect(NEW_CHECKS_FLAG).toBe("conformance-new-checks");
    expect(CLIENT_FEATURE_FLAG_KEYS).toContain(NEW_CHECKS_FLAG);
  });
});

describe("hidden checks", () => {
  it("hides a new check unless the flag is on", () => {
    expect(isHiddenCheckId("test-new-oauth-check")).toBe(true);
    expect(isHiddenCheckId("test-new-oauth-check", false)).toBe(true);
    expect(isHiddenCheckId("test-new-oauth-check", true)).toBe(false);
    expect(isHiddenCheckId(PROTOCOL)).toBe(false);
  });

  it("drops hidden rows and finds a hidden key", () => {
    const rows = [{ id: PROTOCOL }, { id: "test-new-protocol-check" }];
    expect(withoutHiddenChecks(rows)).toEqual([{ id: PROTOCOL }]);
    expect(withoutHiddenChecks(rows, true)).toEqual(rows);
    expect(hiddenCheckKey(PROBES.tasksOverrides)).toBe(
      "test-new-tasks-tool-check",
    );
    expect(hiddenCheckKey(PROBES.tasksOverrides, true)).toBeUndefined();
    expect(hiddenCheckKey(undefined)).toBeUndefined();
  });

  it("lists the Tasks tool checks with the new ones only when on", () => {
    expect(shownTasksToolCheckIds()).toEqual([...MCP_TASKS_TOOL_CHECK_IDS]);
    expect(shownTasksToolCheckIds(true)).toEqual([
      ...MCP_TASKS_TOOL_CHECK_IDS,
      "test-new-tasks-tool-check",
    ]);
  });
});

describe("runnableSelection", () => {
  it("cuts picks saved while the flag was on when it is off", () => {
    for (const picked of [
      runnableSelection(SAVED, "auto"),
      runnableSelection(SAVED, "auto", false),
    ]) {
      expect(picked?.protocol).toEqual([PROTOCOL]);
      expect(picked?.apps).toEqual([APPS]);
      expect(picked?.tasks).toEqual([TASKS]);
    }
  });

  it("keeps them when the flag is on", () => {
    const picked = runnableSelection(SAVED, "auto", true);
    expect(picked?.protocol).toEqual(SAVED.protocol);
    expect(picked?.apps).toEqual(SAVED.apps);
    expect(picked?.tasks).toEqual(SAVED.tasks);
  });

  it("reads saved defaults the same way", () => {
    expect(storedSelection({ defaultChecks: SAVED }).tasks).toEqual([TASKS]);
    expect(storedSelection({ defaultChecks: SAVED }, true).tasks).toEqual(
      SAVED.tasks,
    );
  });
});

describe("withoutTaskAnswersCheck", () => {
  it("turns the whole suite into the checks this user sees", () => {
    const off = withoutTaskAnswersCheck(undefined).tasks;
    expect(off).not.toContain(TASK_ANSWERS_CHECK);
    expect(off).not.toContain("test-new-tasks-check");
    const on = withoutTaskAnswersCheck(undefined, true).tasks;
    expect(on).not.toContain(TASK_ANSWERS_CHECK);
    expect(on).toContain("test-new-tasks-check");
  });
});

describe("what a run sends", () => {
  it("sends a new protocol check's prompt pick only when on", () => {
    expect(promptOverridesForRun(PROBES.promptOverrides)).toEqual({});
    expect(
      promptOverridesForRun(PROBES.promptOverrides, undefined, true),
    ).toEqual(PROBES.promptOverrides);
    expect(
      protocolRunOptions(PROBES, undefined, "auto").promptOverrides,
    ).toBeUndefined();
    expect(
      protocolRunOptions(PROBES, undefined, "auto", true).promptOverrides,
    ).toEqual(PROBES.promptOverrides);
  });

  it("sends a new Tasks check's own tool only when on", () => {
    expect(tasksRunOptions(PROBES, undefined).checkOverrides).toBeUndefined();
    expect(tasksRunOptions(PROBES, undefined, true).checkOverrides).toEqual({
      "test-new-tasks-tool-check": { toolName: "new-check-tool" },
    });
  });

  it("leaves out a new Tasks check's own tool when the check is not picked", () => {
    const picked = { tasks: [TASKS] } as ConformanceSelection;
    expect(
      tasksRunOptions(PROBES, picked, true).checkOverrides,
    ).toBeUndefined();
  });
});

describe("conformanceSuiteConfigs", () => {
  const settings = { selection: SAVED, probes: PROBES };

  it("never hands a run a check behind the flag by default", () => {
    const configs = conformanceSuiteConfigs(settings, "auto");
    expect(configs.protocol.checkIds).toEqual([PROTOCOL]);
    expect(configs.protocol.promptOverrides).toBeUndefined();
    expect(configs.apps).toEqual({ checkIds: [APPS] });
    expect(configs.tasks.checkIds).toEqual([TASKS]);
    expect(configs.tasks.checkOverrides).toBeUndefined();
  });

  it("hands them over when the flag is on", () => {
    const configs = conformanceSuiteConfigs(settings, "auto", true);
    expect(configs.protocol.checkIds).toEqual(SAVED.protocol);
    expect(configs.protocol.promptOverrides).toEqual(PROBES.promptOverrides);
    expect(configs.apps).toEqual({ checkIds: SAVED.apps });
    expect(configs.tasks.checkIds).toEqual(SAVED.tasks);
    expect(configs.tasks.checkOverrides).toEqual({
      "test-new-tasks-tool-check": { toolName: "new-check-tool" },
    });
  });
});

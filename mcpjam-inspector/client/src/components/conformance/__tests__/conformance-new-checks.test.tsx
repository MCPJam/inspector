import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, renderHook, screen } from "@testing-library/react";

// The real lists are empty until the first check lands behind the flag, so
// this file gives them test-only ids. Nothing outside this file sees them.
vi.mock("../../../../../../sdk/src/conformance-new-check-ids", () => ({
  NEW_MCP_CHECK_IDS: ["test-new-protocol-check"],
  NEW_MCP_TASKS_CHECK_IDS: [
    "test-new-tasks-check",
    "test-new-tasks-tool-check",
  ],
  NEW_MCP_TASKS_TOOL_CHECK_IDS: ["test-new-tasks-tool-check"],
  NEW_MCP_APPS_CHECK_IDS: ["test-new-apps-check"],
  NEW_OAUTH_CHECK_IDS: ["test-new-oauth-check"],
}));

const flags = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: (key: string) => flags.values[key],
}));
const run = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apis/mcp-conformance-api", () => ({ runTasksConformance: run }));

import {
  CHECK_ERAS,
  CONFORMANCE_CHECK_METADATA,
  MCP_APPS_CHECK_IDS,
  MCP_CHECK_IDS,
  MCP_TASKS_CHECK_IDS,
  taskGroupFailure,
  type MCPTasksCheckId,
} from "@mcpjam/sdk/browser";
import type { ConformanceSelection } from "@/hooks/use-conformance-run";
import { runTaskConformanceGroups } from "@/hooks/run-task-conformance-groups";
import {
  taskProbePartIsSelected,
  type ConformanceProbes,
} from "@/hooks/use-conformance-probes";
import { useShownSelectionRef } from "@/hooks/use-shown-selection-ref";
import {
  checkCatalogs,
  nothingPicked,
  withPicked,
} from "../ConformanceCheckPicker";
import { SuiteReportCases } from "../ConformanceSavedChecks";
import {
  OAUTH_SCORABLE_CATALOG,
  appsCatalog,
  oauthCatalog,
  oauthUnscoredCatalog,
  protocolCatalog,
  shownTasksCatalog,
  suiteCatalog,
  tasksCatalog,
  useNewChecksEnabled,
} from "../conformance-catalogs";

// A real check brings its SDK records; the test-only ids need the two the
// lists read: the protocol check's eras and the OAuth check's metadata.
Object.assign(CHECK_ERAS, { "test-new-protocol-check": ["legacy", "modern"] });
Object.assign(CONFORMANCE_CHECK_METADATA, {
  "test-new-oauth-check": {
    title: "Test New OAuth Check",
    summary: "A test-only check.",
    alwaysUnscored: true,
  },
});

const NEW_IDS = [
  "test-new-protocol-check",
  "test-new-tasks-check",
  "test-new-tasks-tool-check",
  "test-new-apps-check",
  "test-new-oauth-check",
];
const ids = (catalog: ReadonlyArray<{ id: string }>) =>
  catalog.map((entry) => entry.id);

beforeEach(() => {
  flags.values = {};
  run.mockReset();
});

describe("useNewChecksEnabled", () => {
  it("is on only when the flag is exactly true", () => {
    expect(renderHook(() => useNewChecksEnabled()).result.current).toBe(false);
    flags.values = { "conformance-new-checks": "variant" };
    expect(renderHook(() => useNewChecksEnabled()).result.current).toBe(false);
    flags.values = { "conformance-new-checks": true };
    expect(renderHook(() => useNewChecksEnabled()).result.current).toBe(true);
  });
});

describe("catalogs", () => {
  const everyCatalog = (newChecks?: boolean) => [
    ...protocolCatalog("auto", newChecks),
    ...appsCatalog(newChecks),
    ...tasksCatalog(newChecks),
    ...shownTasksCatalog(true, newChecks),
    ...shownTasksCatalog(false, newChecks),
    ...oauthCatalog(newChecks),
    ...oauthUnscoredCatalog(newChecks),
    ...OAUTH_SCORABLE_CATALOG,
    ...Object.values(checkCatalogs("auto", newChecks)).flat(),
    ...["protocol", "apps", "tasks", "oauth"].flatMap((suite) =>
      suiteCatalog(suite, newChecks),
    ),
  ];

  it("lists no new check in any suite with the flag off", () => {
    for (const newChecks of [undefined, false]) {
      const listed = ids(everyCatalog(newChecks));
      for (const id of NEW_IDS) expect(listed).not.toContain(id);
    }
    expect(ids(protocolCatalog("auto"))).toEqual([...MCP_CHECK_IDS]);
    expect(ids(appsCatalog())).toEqual([...MCP_APPS_CHECK_IDS]);
    expect(ids(tasksCatalog())).toEqual([...MCP_TASKS_CHECK_IDS]);
  });

  it("lists each suite's new checks with the flag on", () => {
    expect(ids(protocolCatalog("auto", true))).toContain(
      "test-new-protocol-check",
    );
    expect(ids(appsCatalog(true))).toContain("test-new-apps-check");
    expect(ids(shownTasksCatalog(false, true))).toEqual(
      expect.arrayContaining([
        "test-new-tasks-check",
        "test-new-tasks-tool-check",
      ]),
    );
    expect(ids(oauthCatalog(true))).toContain("test-new-oauth-check");
    expect(ids(suiteCatalog("oauth", true))).toContain("test-new-oauth-check");
    expect(ids(suiteCatalog("tasks", true))).toContain("test-new-tasks-check");
  });

  it("never offers a new OAuth check as one that counts toward the score", () => {
    expect(ids(OAUTH_SCORABLE_CATALOG)).not.toContain("test-new-oauth-check");
  });
});

describe("picking", () => {
  const off = checkCatalogs("auto");
  const on = checkCatalogs("auto", true);

  it("goes back to the whole suite when every shown check is picked", () => {
    const some = { apps: [MCP_APPS_CHECK_IDS[0]] } as ConformanceSelection;
    expect(withPicked(some, "apps", off.apps, ids(off.apps), true).apps).toBe(
      undefined,
    );
    expect(
      withPicked(some, "apps", on.apps, ids(on.apps), true, true).apps,
    ).toBe(undefined);
  });

  it("keeps a new check's pick with the flag on and drops it with the flag off", () => {
    const next = withPicked(
      {},
      "apps",
      on.apps,
      [MCP_APPS_CHECK_IDS[0]],
      false,
      true,
    );
    expect(next.apps).toContain("test-new-apps-check");
    expect(next.apps).not.toContain(MCP_APPS_CHECK_IDS[0]);
    const hidden = withPicked(
      next,
      "apps",
      off.apps,
      [MCP_APPS_CHECK_IDS[0]],
      false,
    );
    expect(hidden.apps).not.toContain("test-new-apps-check");
  });

  it("counts a run of only new checks as something picked, with the flag on", () => {
    const onlyNew = {
      protocol: [],
      tasks: [],
      apps: ["test-new-apps-check"],
      oauth: false,
    } as unknown as ConformanceSelection;
    expect(nothingPicked(onlyNew, on)).toBe(false);
    expect(nothingPicked(onlyNew, off)).toBe(true);
  });
});

describe("a run's picks", () => {
  it("names the new Tasks checks only with the flag on when the update check is hidden", () => {
    const picks = () =>
      renderHook(() => useShownSelectionRef(undefined)).result.current;
    expect(picks().current.selection?.tasks).not.toContain(
      "test-new-tasks-check",
    );
    expect(picks().current.newChecks).toBe(false);
    flags.values = { "conformance-new-checks": true };
    expect(picks().current.selection?.tasks).toContain("test-new-tasks-check");
    expect(picks().current.newChecks).toBe(true);
  });
});

describe("Tasks inputs for a new check", () => {
  const probes = {
    tasksOverrides: Object.fromEntries(
      MCP_TASKS_CHECK_IDS.map((id) => [id, { toolName: "own-tool" }]),
    ),
  } as ConformanceProbes;

  it("needs the suite tool for a new tool check only with the flag on", () => {
    // Every main check has its own tool, so only the new one can use the default.
    expect(taskProbePartIsSelected("tasksProbe", probes)).toBe(false);
    expect(taskProbePartIsSelected("tasksProbe", probes, undefined, true)).toBe(
      true,
    );
  });

  it("ignores a hidden check's own field", () => {
    expect(taskProbePartIsSelected("test-new-tasks-tool-check", probes)).toBe(
      false,
    );
    expect(
      taskProbePartIsSelected(
        "test-new-tasks-tool-check",
        probes,
        undefined,
        true,
      ),
    ).toBe(true);
  });

  const blank = {
    checkOverrides: { "test-new-tasks-tool-check": { toolName: " " } },
    toolName: "suite-tool",
  } as Parameters<typeof runTaskConformanceGroups>[1];
  const passed = (checkIds: MCPTasksCheckId[]) => {
    const result = taskGroupFailure(checkIds, "", "fixture");
    result.checks = result.checks.map((check) => ({
      ...check,
      status: "passed",
      skipReason: undefined,
      error: undefined,
    }));
    return { success: true, result };
  };

  it("holds back a new check whose own tool is blank, with the flag on", async () => {
    run.mockImplementation(
      (_name: string, group: { checkIds: MCPTasksCheckId[] }) =>
        Promise.resolve(passed(group.checkIds)),
    );
    const result = await runTaskConformanceGroups(
      "fixture",
      { ...blank, newChecks: true },
      () => true,
    );
    const sent = run.mock.calls.flatMap(([, group]) => group.checkIds);
    expect(sent).toContain("test-new-tasks-check");
    expect(sent).not.toContain("test-new-tasks-tool-check");
    // The flag answer plans the groups; it is not part of a request.
    for (const [, group] of run.mock.calls) {
      expect(group).not.toHaveProperty("newChecks");
      expect(group).not.toHaveProperty("__newChecks");
    }
    // The result has a row for each new check too. (The test-only ids have no
    // SDK metadata, so those two rows cannot be matched by id here.)
    expect(result?.checks).toHaveLength(MCP_TASKS_CHECK_IDS.length + 2);
  });

  it("sends no new check with the flag off", async () => {
    run.mockImplementation(
      (_name: string, group: { checkIds: MCPTasksCheckId[] }) =>
        Promise.resolve(passed(group.checkIds)),
    );
    const result = await runTaskConformanceGroups(
      "fixture",
      { toolName: "suite-tool" },
      () => true,
    );
    const sent = run.mock.calls.flatMap(([, group]) => group.checkIds);
    expect(sent).toEqual(expect.arrayContaining([...MCP_TASKS_CHECK_IDS]));
    for (const id of NEW_IDS) {
      expect(sent).not.toContain(id);
      expect(result?.checks.map((check) => check.id)).not.toContain(id);
    }
  });
});

describe("run history", () => {
  const cases = [
    {
      id: "ui-tool-metadata-valid",
      title: "UI Tool Metadata Valid",
      status: "passed",
    },
    {
      id: "test-new-apps-check",
      title: "Test New Apps Check",
      status: "passed",
    },
  ];
  const show = () =>
    render(
      <SuiteReportCases
        suiteKind="apps"
        incompleteReason={null}
        load
        inlineCases={cases}
      />,
    );

  it("shows no row for a new check with the flag off", () => {
    show();
    expect(screen.getByText("UI Tool Metadata Valid")).toBeInTheDocument();
    expect(screen.queryByText("Test New Apps Check")).not.toBeInTheDocument();
  });

  it("shows the row with the flag on", () => {
    flags.values = { "conformance-new-checks": true };
    show();
    expect(screen.getByText("Test New Apps Check")).toBeInTheDocument();
  });
});

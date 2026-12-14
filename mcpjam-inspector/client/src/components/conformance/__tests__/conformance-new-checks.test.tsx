import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, renderHook, screen } from "@testing-library/react";

// No flag is on, so the Tasks update check stays hidden.
const flags = vi.hoisted(() => ({ values: {} as Record<string, unknown> }));
vi.mock("@/lib/feature-flags", () => ({
  useFeatureFlagEnabled: (key: string) => flags.values[key],
}));
const run = vi.hoisted(() => vi.fn());
vi.mock("@/lib/apis/mcp-conformance-api", () => ({ runTasksConformance: run }));

import {
  MCP_APPS_CHECK_IDS,
  MCP_CHECK_IDS,
  MCP_TASKS_CHECK_IDS,
  MCP_TASKS_TOOL_CHECK_IDS,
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
  OAUTH_ADVICE_CATALOG,
  appsCatalog,
  oauthCatalog,
  protocolCatalog,
  shownTasksCatalog,
  suiteCatalog,
  tasksCatalog,
} from "../conformance-catalogs";

// One of the checks added last to each suite.
const PROTOCOL = "modern-missing-meta-rejected";
const APPS = "ui-tool-result-content-present";
const TASKS = "tasks-created-task-readable";
const OAUTH = "oauth_iss_advertised_when_sent";

const ids = (catalog: ReadonlyArray<{ id: string }>) =>
  catalog.map((entry) => entry.id);

beforeEach(() => {
  flags.values = {};
  run.mockReset();
});

describe("catalogs", () => {
  it("list every check of each suite, the ones added last included", () => {
    expect(ids(protocolCatalog("auto"))).toEqual([...MCP_CHECK_IDS]);
    expect(ids(appsCatalog())).toEqual([...MCP_APPS_CHECK_IDS]);
    expect(ids(tasksCatalog())).toEqual([...MCP_TASKS_CHECK_IDS]);
    expect(ids(protocolCatalog("auto"))).toContain(PROTOCOL);
    expect(ids(appsCatalog())).toContain(APPS);
    expect(ids(shownTasksCatalog(false))).toContain(TASKS);
    expect(ids(oauthCatalog())).toContain(OAUTH);
    expect(ids(suiteCatalog("oauth"))).toContain(OAUTH);
    expect(ids(suiteCatalog("tasks"))).toContain(TASKS);
  });

  it("keeps the optional iss tip separate from the required metadata check", () => {
    expect(ids(OAUTH_ADVICE_CATALOG)).toEqual(["readiness-oauth-iss-advertised"]);
    expect(ids(oauthCatalog())).not.toContain("readiness-oauth-iss-advertised");
  });
});

describe("picking", () => {
  const catalogs = checkCatalogs("auto");

  it("goes back to the whole suite when every check is picked", () => {
    const some = { apps: [MCP_APPS_CHECK_IDS[0]] } as ConformanceSelection;
    expect(
      withPicked(some, "apps", catalogs.apps, ids(catalogs.apps), true).apps,
    ).toBe(undefined);
  });

  it("keeps the pick of a check added last when another is left out", () => {
    const next = withPicked(
      {},
      "apps",
      catalogs.apps,
      [MCP_APPS_CHECK_IDS[0]],
      false,
    );
    expect(next.apps).toContain(APPS);
    expect(next.apps).not.toContain(MCP_APPS_CHECK_IDS[0]);
  });

  it("counts a run of only a check added last as something picked", () => {
    const onlyNew = {
      protocol: [],
      tasks: [],
      apps: [APPS],
      oauth: false,
    } as unknown as ConformanceSelection;
    expect(nothingPicked(onlyNew, catalogs)).toBe(false);
  });
});

describe("a run's picks", () => {
  it("name the Tasks checks added last when the update check is hidden", () => {
    const picks = renderHook(() => useShownSelectionRef(undefined)).result
      .current;
    expect(picks.current?.tasks).toContain(TASKS);
    expect(picks.current?.tasks).not.toContain("tasks-update-ack-shape");
  });
});

describe("Tasks inputs for a check added last", () => {
  /** Every Tasks tool check with its own tool, but `without`. */
  const ownTools = (without?: string) =>
    ({
      tasksOverrides: Object.fromEntries(
        MCP_TASKS_TOOL_CHECK_IDS.filter((id) => id !== without).map((id) => [
          id,
          { toolName: "own-tool" },
        ]),
      ),
    }) as ConformanceProbes;

  it("needs the suite tool while it has no tool of its own", () => {
    expect(taskProbePartIsSelected("tasksProbe", ownTools())).toBe(false);
    expect(taskProbePartIsSelected("tasksProbe", ownTools(TASKS))).toBe(true);
  });

  it("counts its own field", () => {
    expect(taskProbePartIsSelected(TASKS, ownTools())).toBe(true);
  });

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

  it("holds it back while its own tool is blank", async () => {
    run.mockImplementation(
      (_name: string, group: { checkIds: MCPTasksCheckId[] }) =>
        Promise.resolve(passed(group.checkIds)),
    );
    const result = await runTaskConformanceGroups(
      "fixture",
      {
        checkOverrides: { [TASKS]: { toolName: " " } },
        toolName: "suite-tool",
      } as Parameters<typeof runTaskConformanceGroups>[1],
      () => true,
    );
    const sent = run.mock.calls.flatMap(([, group]) => group.checkIds);
    expect(sent).toContain("tasks-get-status-valid");
    expect(sent).not.toContain(TASKS);
    // The result still has a row for every check, the held one included.
    expect(result?.checks).toHaveLength(MCP_TASKS_CHECK_IDS.length);
    expect(result?.checks.map((check) => check.id)).toContain(TASKS);
  });
});

describe("run history", () => {
  it("shows a row for each saved check, the ones added last included", () => {
    render(
      <SuiteReportCases
        suiteKind="apps"
        incompleteReason={null}
        load
        inlineCases={[
          {
            id: "ui-tool-metadata-valid",
            title: "UI Tool Metadata Valid",
            status: "passed",
          },
          {
            id: APPS,
            title: "UI Tool Result Has Content",
            status: "passed",
          },
        ]}
      />,
    );
    expect(screen.getByText("UI Tool Metadata Valid")).toBeInTheDocument();
    expect(screen.getByText("UI Tool Result Has Content")).toBeInTheDocument();
  });
});

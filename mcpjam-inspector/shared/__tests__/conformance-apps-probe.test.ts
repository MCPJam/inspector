import { describe, expect, it } from "vitest";
import {
  UI_TOOL_RESULT_CHECK,
  appsRunOptions,
  linksUiResource,
  uiToolResultCheckRuns,
} from "../conformance-apps-probe";
import { probesAfterRun } from "../conformance-settings";
import {
  decodeStoredProbes,
  encodeStoredProbes,
} from "../conformance-stored-probes";

const probe = { toolName: "show_chart", arguments: { range: "week" } };

describe("the Apps UI tool pick", () => {
  it("is sent with a run only when its check runs and a tool is named", () => {
    const sent = (
      named: { toolName: string } | undefined,
      picked: string[] | undefined,
    ) => appsRunOptions(named, picked, "auto").uiToolResultProbe;
    expect(sent(probe, undefined)).toBe(probe);
    expect(sent(probe, [UI_TOOL_RESULT_CHECK])).toBe(probe);
    expect(sent(probe, ["ui-tool-metadata-valid"])).toBeUndefined();
    expect(sent(probe, [])).toBeUndefined();
    expect(sent(undefined, undefined)).toBeUndefined();
    expect(sent({ toolName: " " }, undefined)).toBeUndefined();
  });

  it("carries the picked checks and the pinned version", () => {
    expect(appsRunOptions(undefined, ["a"], "2025-11-25")).toEqual({
      checkIds: ["a"],
      protocolVersion: "2025-11-25",
    });
    expect(appsRunOptions(undefined, undefined, "auto")).toEqual({
      checkIds: undefined,
      protocolVersion: undefined,
    });
  });

  it("counts the check as running when every Apps check is picked", () => {
    expect(uiToolResultCheckRuns(undefined)).toBe(true);
    expect(uiToolResultCheckRuns([UI_TOOL_RESULT_CHECK])).toBe(true);
    expect(uiToolResultCheckRuns(["ui-tool-metadata-valid"])).toBe(false);
  });

  it("is saved with the server under its own key, arguments as JSON", () => {
    const stored = encodeStoredProbes({ uiToolResultProbe: probe });
    expect(stored.uiToolResultProbe).toEqual({
      toolName: "show_chart",
      arguments: '{"range":"week"}',
    });
    expect(decodeStoredProbes(stored)).toEqual({ uiToolResultProbe: probe });
  });

  it("is not saved with a blank tool name, which the backend refuses", () => {
    expect(
      encodeStoredProbes({ uiToolResultProbe: { toolName: " " } }),
    ).not.toHaveProperty("uiToolResultProbe");
  });

  it("keeps the new pick after a run of its check, and the saved one otherwise", () => {
    const saved = { uiToolResultProbe: { toolName: "saved_tool" } };
    const draft = { uiToolResultProbe: { toolName: "new_tool" } };
    expect(probesAfterRun(saved, draft, undefined, "2025-11-25")).toEqual(draft);
    expect(
      probesAfterRun(saved, draft, { apps: [UI_TOOL_RESULT_CHECK] }, "2025-11-25"),
    ).toEqual(draft);
    expect(
      probesAfterRun(
        saved,
        draft,
        { apps: ["ui-tool-metadata-valid"] },
        "2025-11-25",
      ),
    ).toEqual(saved);
  });
});

describe("linksUiResource", () => {
  it("is true for a tool that links a UI resource, in either form", () => {
    expect(linksUiResource({ ui: { resourceUri: "ui://chart" } })).toBe(true);
    expect(linksUiResource({ "ui/resourceUri": "ui://chart" })).toBe(true);
  });

  it("is false for any other tool", () => {
    expect(linksUiResource(undefined)).toBe(false);
    expect(linksUiResource({})).toBe(false);
    expect(linksUiResource({ ui: { visibility: ["app"] } })).toBe(false);
    expect(linksUiResource({ ui: { resourceUri: 7 } })).toBe(false);
  });
});

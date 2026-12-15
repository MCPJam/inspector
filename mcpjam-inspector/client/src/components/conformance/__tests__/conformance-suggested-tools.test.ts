import { describe, expect, it } from "vitest";
import type { ConformanceProbes } from "@/shared/conformance-settings";
import {
  withSuggestedTools,
  type SuggestableTool,
} from "../conformance-suggested-tools";

const OUTPUT = "modern-tool-output-schema-conformant";
const S128 = "modern-missing-name-header-error-code";
const S129 = "modern-missing-name-header-status";
const ABSENT = "modern-param-header-not-expected-when-absent";
const UI = "ui-tool-result-content-present";

const empty = { type: "object", properties: {} };
const needsArgs = {
  type: "object",
  properties: { city: { type: "string" } },
  required: ["city"],
};
const header = {
  type: "object",
  properties: {
    region: { type: "string", "x-mcp-header": "Region" },
  },
};

function tool(
  name: string,
  extra: Partial<SuggestableTool> = {},
): SuggestableTool {
  return {
    name,
    readOnly: true,
    inputSchema: empty,
    hasOutputSchema: false,
    linksUi: false,
    ...extra,
  };
}

function fill(
  probes: ConformanceProbes,
  tools: SuggestableTool[],
  runs: readonly string[] | "all" = "all",
  differentHeaderCatalog = false,
) {
  return withSuggestedTools(
    probes,
    { tools, differentHeaderCatalog },
    (id) => runs === "all" || runs.includes(id),
  );
}

describe("withSuggestedTools", () => {
  it("fills a read-only tool that needs no arguments", () => {
    const probes = fill({}, [
      tool("write", { readOnly: false, hasOutputSchema: true }),
      tool("echo", { hasOutputSchema: true }),
    ]);
    expect(probes.toolCallProbe).toEqual({ toolName: "echo" });
  });

  it("skips a tool that needs arguments", () => {
    const probes = fill({}, [
      tool("search", { hasOutputSchema: true, inputSchema: needsArgs }),
      tool("echo", { hasOutputSchema: true }),
    ]);
    expect(probes.toolCallProbe).toEqual({ toolName: "echo" });
  });

  it("leaves the picker empty when no tool can be called", () => {
    const probes = fill({}, [
      tool("write", { readOnly: false, hasOutputSchema: true }),
    ]);
    expect(probes).toEqual({});
  });

  it("keeps a tool the user already picked", () => {
    const probes = fill(
      { toolCallProbe: { toolName: "kept" } },
      [tool("echo", { hasOutputSchema: true })],
    );
    expect(probes.toolCallProbe).toEqual({ toolName: "kept" });
  });

  it("keeps a picker the user cleared", () => {
    const cleared: ConformanceProbes = {
      toolCallProbe: null,
      absentParamHeaderProbe: null,
      uiToolResultProbe: null,
      missingNameHeaderErrorCodeProbe: null,
      missingNameHeaderStatusProbe: null,
    };
    expect(
      fill(cleared, [
        tool("echo", { hasOutputSchema: true, linksUi: true, inputSchema: header }),
      ]),
    ).toBe(cleared);
  });

  it("does not give the name-header checks their own tool when they inherit the output tool", () => {
    const probes = fill({}, [tool("echo", { hasOutputSchema: true })]);
    expect(probes.toolCallProbe).toEqual({ toolName: "echo" });
    expect(probes).not.toHaveProperty("missingNameHeaderErrorCodeProbe");
    expect(probes).not.toHaveProperty("missingNameHeaderStatusProbe");
  });

  it("fills the name-header checks when the output check has no tool", () => {
    const probes = fill({}, [tool("echo")], [S128, S129]);
    expect(probes.missingNameHeaderErrorCodeProbe).toEqual({ toolName: "echo" });
    expect(probes.missingNameHeaderStatusProbe).toEqual({ toolName: "echo" });
    expect(probes).not.toHaveProperty("toolCallProbe");
  });

  it("fills the absent-header check from an optional header argument", () => {
    const probes = fill({}, [tool("region", { inputSchema: header })], [ABSENT]);
    expect(probes.absentParamHeaderProbe).toEqual({ toolName: "region" });
  });

  it("does not fill the absent-header check when its picker is a name box", () => {
    const probes = withSuggestedTools(
      {},
      {
        tools: [tool("region", { inputSchema: header })],
        differentHeaderCatalog: true,
      },
      (id) => id === ABSENT,
    );
    expect(probes).toEqual({});
  });

  it("fills the Apps UI tool from a tool that links a UI resource", () => {
    const probes = fill({}, [tool("chart", { linksUi: true })], [UI]);
    expect(probes.uiToolResultProbe).toEqual({ toolName: "chart" });
  });

  it("fills a check only when that check runs", () => {
    const probes = fill({}, [tool("echo", { hasOutputSchema: true })], []);
    expect(probes).toEqual({});
    expect(
      fill({}, [tool("echo", { hasOutputSchema: true })], [OUTPUT]).toolCallProbe,
    ).toEqual({ toolName: "echo" });
  });

  it("returns the same probes when nothing is filled", () => {
    const probes = { logProbe: { toolName: "log" } };
    expect(fill(probes, [tool("echo", { readOnly: false })])).toBe(probes);
  });
});

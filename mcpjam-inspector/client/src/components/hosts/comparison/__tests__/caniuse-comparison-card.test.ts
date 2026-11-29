import { bundledHostCompatCatalog } from "@mcpjam/sdk/host-compat";
import { describe, expect, it } from "vitest";
import { hostConfigField } from "@/lib/host-config-field-schema";
import { comparisonImageRows, measuredDifferenceOffset } from "../caniuse-comparison-card";
import { buildCaniuseMatrixFields } from "../caniuse-matrix-fields";
import { buildPresetCompareEntries } from "../host-compare-presets";

const { subjects } = buildPresetCompareEntries(bundledHostCompatCatalog());
const clients = ["chatgpt-work", "chatgpt", "chatgpt-work-desktop"].map(
  (id) => subjects[`preset:${id}`],
);
const events = hostConfigField("eventsDeliveryModes");
const protocol = hostConfigField("supportedProtocolVersions");

describe("comparison image rows", () => {
  it("finds the late difference in the most similar CSS value", () => {
    const prefix = "color-mix(in srgb, rgb(64, 201, 119) 12%, rgb(";
    const value = prefix + "33, 33, 33))";
    expect(measuredDifferenceOffset(value, [
      value, "#fff", prefix + "40, 40, 40))",
    ])).toBe(prefix.length);
  });

  it("shows measured client versions and style values when those rows are selected", () => {
    const version = hostConfigField("clientInfo.version");
    const radius = hostConfigField("styles.--border-radius-md");
    const rows = comparisonImageRows([
      { ...version, read: (config) => config === clients[0].config ? "2.1" : "2.0" },
      { ...radius, read: () => ({ raw: "8px", same: "8px" }) },
    ], clients);

    expect(rows[0].cells.map(({ label, status }) => [label, status])).toEqual([
      ["2.1", "value"], ["2.0", "value"], ["2.0", "value"],
    ]);
    expect(comparisonImageRows(
      [{ ...radius, read: () => ({ light: "8px", dark: "4px" }) }], clients,
    )[0].cells[0]).toEqual({ label: "Light 8px\nDark 4px", status: "value" });
  });

  it("puts published differences ahead of gaps in test coverage", () => {
    const rows = comparisonImageRows(
      [
        { ...events, read: (config) => config === clients[0].config ? ["poll"] : undefined },
        { ...events, read: (config) => config === clients[0].config ? ["push"] : [] },
      ],
      clients,
    );

    expect(rows.map(({ difference }) => difference)).toEqual([2, 1, 1, 1]);
    expect(rows[0].cells.map(({ status }) => status)).toEqual([
      "supported", "unsupported", "unsupported",
    ]);
    expect(rows[1].cells.map(({ status }) => status)).toEqual([
      "supported", "unknown", "unknown",
    ]);
  });

  it("uses the selected protocol version and preserves unpublished results", () => {
    const revision = "2026-07-28";
    const field = {
      ...protocol,
      read: (config: Parameters<typeof protocol.read>[0]) => {
        if (config === clients[0].config) return [revision];
        return config === clients[1].config ? [] : undefined;
      },
    };
    const rows = buildCaniuseMatrixFields([field], field, [{ slice: revision }], revision);

    expect(comparisonImageRows(rows, clients)).toEqual([
      expect.objectContaining({
        label: revision,
        cells: [
          expect.objectContaining({ status: "supported" }),
          expect.objectContaining({ status: "unsupported" }),
          expect.objectContaining({ status: "unknown" }),
        ],
      }),
    ]);
  });
});

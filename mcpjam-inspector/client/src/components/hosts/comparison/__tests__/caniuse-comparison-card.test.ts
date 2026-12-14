import { bundledHostCompatCatalog } from "@mcpjam/sdk/host-compat";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hostConfigField, type HostConfigFieldDef } from "@/lib/host-config-field-schema";
import {
  comparisonImageRows,
  drawCaniuseComparisonCard,
  measuredDifferenceOffset,
} from "../caniuse-comparison-card";
import { buildCaniuseMatrixFields } from "../caniuse-matrix-fields";
import { fitText } from "../caniuse-share-canvas";
import { buildPresetCompareEntries } from "../host-compare-presets";

const { subjects } = buildPresetCompareEntries(bundledHostCompatCatalog());
const clients = ["chatgpt-work", "chatgpt", "chatgpt-work-desktop"].map(
  (id) => subjects[`preset:${id}`],
);
const events = hostConfigField("eventsDeliveryModes");
const protocol = hostConfigField("supportedProtocolVersions");

describe("comparison image rows", () => {
  it("compares model evidence readings instead of stringifying objects", () => {
    const [row] = comparisonImageRows(
      [hostConfigField("modelVisibility.content")],
      [subjects["preset:chatgpt"], subjects["preset:claude"], subjects["preset:muse"]],
    );
    expect(row.difference).toBe(2);
    expect(row.cells[0].label).toContain("Reply evidence only");
    expect(row.cells[0].label).not.toContain("[object Object]");
    expect(row.cells[1].label).not.toBe(row.cells[0].label);
    expect(row.cells[2].status).toBe("untested");
  });

  it("fits each measured call path on a separate line in the comparison image", () => {
    const [row] = comparisonImageRows(
      [hostConfigField("modelVisibility.content")],
      [subjects["preset:codex"], subjects["preset:codex-cli"]],
    );
    const [desktop, cli] = row.cells.map(({ label }) => label.split("\n", 2));
    expect(row.difference).toBe(2);
    expect(desktop[0]).toBe(cli[0]);
    expect(desktop[1]).toContain("Code (full value) · Captured");
    expect(cli).toHaveLength(1);
  });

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
      "supported", "untested", "untested",
    ]);
  });

  it("gives measured negative results the unsupported status used by the public matrix", () => {
    const roots = hostConfigField("capabilities.roots");
    const field: HostConfigFieldDef = {
      ...roots,
      read: (config) => config === clients[0].config ? { listChanged: true } : undefined,
    };

    expect(comparisonImageRows([field], clients)[0].cells).toEqual([
      { label: "Supported", status: "supported" },
      { label: "Not supported", status: "unsupported" },
      { label: "Not supported", status: "unsupported" },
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
          expect.objectContaining({ status: "untested" }),
        ],
      }),
    ]);
  });
});

describe("comparison image text", () => {
  it("keeps a difference in the last character when the value is clipped", () => {
    const measure = (shown: string) => shown.length * 10;
    const value = "abcdefghij1234A";
    const offset = measuredDifferenceOffset(value, ["abcdefghij1234B"]);

    expect(fitText(value, 60, measure, offset)).toBe("…1234A");
    expect(fitText("abcdefghij1234B", 60, measure, offset)).toBe("…1234B");
  });
});

describe("comparison image card", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "fonts");
  });

  async function cardText(
    fields: readonly HostConfigFieldDef[],
    { query = "", load = () => Promise.resolve([]) } = {},
  ) {
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { load, ready: Promise.resolve() },
    });
    const canvas = document.createElement("canvas");
    const fillText = vi.fn<(text: string) => void>();
    canvas.getContext("2d")!.fillText = fillText;
    await drawCaniuseComparisonCard(canvas, clients, fields, query, new AbortController().signal);
    return fillText.mock.calls.map(([text]) => text);
  }

  it("draws the card when the brand font fails to load", async () => {
    const labels = await cardText([events], {
      load: () => Promise.reject(new Error("font unavailable")),
    });

    expect(labels).toContain("MCP capability comparison");
  });

  it("keeps distinct background identifiers in a Slack and VS Code export", async () => {
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { ready: Promise.resolve() },
    });
    const compared = [subjects["preset:slack"], subjects["preset:vscode"]];
    const fields = [
      hostConfigField("styles.--color-background-primary"),
      hostConfigField("styles.--color-background-secondary"),
    ];
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    const metrics = ctx.measureText("");
    ctx.measureText = (value) => ({
      ...metrics,
      width: value.length * Number.parseFloat(ctx.font.split(" ")[1]) * 0.52,
    });
    const renderedRows = ["", ""];
    ctx.fillText = (value, x, y) => {
      if (x === 63 && y >= 280 && y < 380) {
        renderedRows[Math.floor((y - 280) / 50)] += value;
      }
    };

    await drawCaniuseComparisonCard(canvas, compared, fields, "", new AbortController().signal);

    expect(renderedRows).toEqual(["--color-background-primary", "--color-background-secondary"]);
  });

  it("draws full, bold status labels at thumbnail-readable sizes across four columns", async () => {
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { ready: Promise.resolve() },
    });
    const fourClients = [...clients, subjects["preset:claude"]];
    const roots = hostConfigField("capabilities.roots");
    const fields = [
      { ...events, read: (config: Parameters<typeof events.read>[0]) =>
        config === fourClients[0].config ? ["poll"] : config === fourClients[1].config ? [] : undefined },
      { ...roots, read: (config: Parameters<typeof roots.read>[0]) =>
        config === fourClients[0].config ? { listChanged: false } : { listChanged: true } },
    ];
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    const metrics = ctx.measureText("");
    const statusLabels = ["Supported", "Not supported", "Partial", "Not yet tested"];
    const drawn = new Set<string>();
    ctx.measureText = (value) => ({
      ...metrics,
      width: value.length * Number.parseFloat(ctx.font.split(" ")[1]) * 0.5,
    });
    ctx.fillText = (value) => {
      if (!statusLabels.includes(value)) return;
      const [weight, size] = ctx.font.split(" ");
      expect(["700", "bold"]).toContain(weight);
      expect(Number.parseFloat(size) / 4).toBeGreaterThanOrEqual(8);
      drawn.add(value);
    };

    await drawCaniuseComparisonCard(canvas, fourClients, fields, "", new AbortController().signal);

    expect(drawn).toEqual(new Set(statusLabels));
  });

  it("does not call coverage gaps differences", async () => {
    const gaps = { ...events, read: (config: Parameters<typeof events.read>[0]) =>
      config === clients[0].config ? ["poll"] : undefined };
    const fields = Array.from({ length: 6 }, () => gaps);
    expect(comparisonImageRows(fields, clients).every(({ difference }) => difference === 1)).toBe(true);

    const labels = await cardText(fields);

    expect(labels).toContain("Matching results across these clients");
    expect(labels).not.toContain("Where the clients differ");
    expect(labels.some((label) => /^5 of \d+ results shown$/.test(label))).toBe(true);
  });

  it("caps a long search query before measuring it", async () => {
    const labels = await cardText([events], { query: "x".repeat(30_000) });
    const search = labels.find((label) => label.startsWith("Search: "));

    expect(search!.length).toBeLessThanOrEqual("Search: ".length + 120);
  });
});

import { bundledHostCompatCatalog, type ExtensionProbeResult } from "@mcpjam/sdk/host-compat";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostConfigField } from "@/lib/host-config-field-schema";
import {
  capabilityCoverage,
  type CapabilityCoverage,
} from "../caniuse-coverage";
import { CANIUSE_EXTENSION_FIELDS } from "../caniuse-extension-probes";
import { drawCaniuseReportCard } from "../caniuse-report-card";
import { buildPresetCompareEntries } from "../host-compare-presets";

const { subjects } = buildPresetCompareEntries(bundledHostCompatCatalog());
const clients = Object.values(subjects);
const events = hostConfigField("eventsDeliveryModes");
const needsFonts = !("fonts" in document);

beforeEach(() => {
  if (needsFonts) {
    Object.defineProperty(document, "fonts", {
      configurable: true,
      value: { ready: Promise.resolve() },
    });
  }
});

afterEach(() => {
  if (needsFonts) Reflect.deleteProperty(document, "fonts");
});

async function cardText(coverage: CapabilityCoverage, title = "MCP Events", slice = "Any mode") {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const fillText = vi.fn<(text: string) => void>();
  ctx.fillText = fillText;
  await drawCaniuseReportCard(
    canvas,
    title,
    slice,
    coverage,
    new AbortController().signal,
  );
  return fillText.mock.calls.map(([text]) => text);
}

describe("caniuse report card", () => {
  it("fits Protocol versions on one line and leaves room above the percentage", async () => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    const textMetrics = ctx.measureText("");
    ctx.measureText = (value) => ({
      ...textMetrics,
      width: (value.length * Number.parseFloat(ctx.font.split(" ")[1])) / 2.2,
    });
    const drawn = new Map<string, { y: number; size: number }>();
    ctx.fillText = (value, _x, y) => {
      drawn.set(value, { y, size: Number.parseFloat(ctx.font.split(" ")[1]) });
    };
    const protocol = hostConfigField("supportedProtocolVersions");
    const coverage = capabilityCoverage(protocol, clients);
    await drawCaniuseReportCard(
      canvas,
      "Protocol versions",
      "All versions",
      coverage,
      new AbortController().signal,
    );

    expect(drawn.has("Client adoption")).toBe(false);
    const title = drawn.get("Protocol versions")!;
    const scope = drawn.get("All versions")!;
    const score = drawn.get(`${coverage.score}%`)!;
    expect(scope.y).toBeGreaterThan(title.y);
    // The canvas shim lacks glyph metrics. Allow for tall numerals and descenders.
    const gap = score.y - score.size * 0.75 - (scope.y + scope.size * 0.15);
    expect(gap).toBeGreaterThanOrEqual(20);
  });

  it("draws the selected protocol version between the title and the percentage", async () => {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    const fillText = vi.fn<(value: string, x: number, y: number) => void>();
    ctx.fillText = fillText;
    const protocol = hostConfigField("supportedProtocolVersions");
    const coverage = capabilityCoverage(protocol, clients, "2026-07-28");
    await drawCaniuseReportCard(
      canvas,
      "Protocol versions",
      "2026-07-28",
      coverage,
      new AbortController().signal,
    );

    const [, titleX, titleY] = fillText.mock.calls.find(([value]) => value === "Protocol versions")!;
    const [, sliceX, sliceY] = fillText.mock.calls.find(([value]) => value === "2026-07-28")!;
    const [, , scoreY] = fillText.mock.calls.find(([value]) => value === `${coverage.score}%`)!;
    expect(sliceX).toBe(titleX);
    expect(sliceY).toBeGreaterThan(titleY);
    expect(sliceY).toBeLessThan(scoreY);
  });

  it("keeps the exact delivery mode alongside MCP Events when it fits", async () => {
    const coverage = capabilityCoverage(events, clients, "poll");
    const labels = await cardText(coverage, "MCP Events", "poll");

    expect(labels).toContain("MCP Events · poll");
  });

  it("draws the mode separately when the combined title is too wide", async () => {
    const coverage = capabilityCoverage(events, clients, "poll");
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    const metrics = ctx.measureText("");
    ctx.measureText = (value) => value === "MCP Events · poll" ? { ...metrics, width: 700 } : metrics;
    const fillText = vi.fn<(text: string) => void>();
    ctx.fillText = fillText;

    await drawCaniuseReportCard(canvas, "MCP Events", "poll", coverage, new AbortController().signal);

    expect(fillText).toHaveBeenCalledWith("MCP Events", 48, 150);
    expect(fillText).toHaveBeenCalledWith("poll", 48, 218);
  });

  it.each([false, true])("keeps wide supporting text in the left column (stacked: %s)", async (stacked) => {
    const coverage = capabilityCoverage(events, clients);
    expect(coverage.full).toBeGreaterThan(0);
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d")!;
    const metrics = ctx.measureText("");
    ctx.measureText = (value) => ({
      ...metrics,
      width: value === "MCP Events · Any mode"
        ? stacked ? 700 : 500
        : value.length * Number.parseFloat(ctx.font.split(" ")[1]) * 0.66,
    });
    const support: { value: string; end: number; y: number }[] = [];
    const labels: string[] = [];
    ctx.fillText = (value, x, y) => {
      labels.push(value);
      if (x === 48 && y >= 449 && y < 549) {
        support.push({ value, end: x + ctx.measureText(value).width, y });
      }
    };

    await drawCaniuseReportCard(canvas, "MCP Events", "Any mode", coverage, new AbortController().signal);

    expect(labels).toContain(stacked ? "Any mode" : "MCP Events · Any mode");
    expect(support).toHaveLength(3);
    expect(support[0].value).toBe(`${coverage.full} of ${coverage.probed} probed clients`);
    expect(support.slice(1).map(({ value }) => value).join(" ")).toBe("support at least one delivery mode");
    expect(support[2].y).toBeGreaterThan(support[1].y);
    expect(support.every(({ end }) => end <= 580)).toBe(true);
  });

  it("features distinct client brands while counting every supported client", async () => {
    const coverage = capabilityCoverage(hostConfigField("supportedProtocolVersions"), clients);
    const labels = await cardText(coverage, "Protocol versions", "");

    expect(coverage.full).toBeGreaterThan(4);
    expect(labels.filter((label) => label === "ChatGPT")).toHaveLength(1);
    expect(labels).toContain("Claude");
    expect(labels).toContain(`+${coverage.full - 3} more`);
  });

  it("prints the numerator and all probed clients alongside the score", async () => {
    const coverage = capabilityCoverage(events, clients);
    expect(coverage.probed).toBeGreaterThan(coverage.published);
    const labels = await cardText(coverage);
    expect(labels).toEqual(
      expect.arrayContaining([
        `${coverage.score}%`,
        `${coverage.full} of ${coverage.probed} probed clients`,
        `${coverage.probed - coverage.published} without a published result`,
      ]),
    );
  });

  it("prints the site name once, before the capability title", async () => {
    const labels = await cardText(capabilityCoverage(events, clients));
    expect(labels[0]).toBe("caniuse.dev");
    expect(labels.filter((label) => label.includes("caniuse.dev"))).toEqual([
      "caniuse.dev",
    ]);
  });

  describe("clients behind a flag", () => {
    const skills = CANIUSE_EXTENSION_FIELDS.find(({ id }) => id === "extensions.skills")!;
    const probed = capabilityCoverage(skills, clients).probedRows.map(({ subject }) => subject);

    async function draw(levels: readonly ExtensionProbeResult["level"][]) {
      const coverage = capabilityCoverage(
        skills,
        levels.map((level, index) => ({
          ...probed[index],
          config: {
            ...probed[index].config,
            extensionProbeResults: [
              {
                extension: "skills",
                specRevision: "abc1234",
                client: null,
                advertised: true,
                checks: [],
                level,
                deviations: [],
                betaFlag: level === "beta" ? "Labs" : null,
                testedAt: "2026-12-08T12:00:00.000Z",
                runUrl: null,
              } satisfies ExtensionProbeResult,
            ],
          },
        })),
      );
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d")!;
      const labels: string[] = [];
      const flags: unknown[] = [];
      ctx.fillText = (value) => void labels.push(value);
      // Only the flag icon strokes a path object; borders stroke without one.
      ctx.stroke = ((path?: unknown) => {
        if (path) flags.push(path);
      }) as typeof ctx.stroke;
      await drawCaniuseReportCard(canvas, skills.label, "", coverage, new AbortController().signal);
      return { labels, flags: flags.length };
    }

    beforeEach(() => vi.stubGlobal("Path2D", class {}));
    afterEach(() => vi.unstubAllGlobals());

    it("flags only those clients and says what the flag means", async () => {
      const { labels, flags } = await draw(["beta", "supported"]);
      // One on the client's tile, one in the legend.
      expect(flags).toBe(2);
      expect(labels).toContain("1 client needs a setting turned on");
    });

    it("counts flagged clients folded into the overflow tile", async () => {
      const { labels } = await draw(Array(6).fill("beta"));
      expect(labels).toContain("+3 more");
      expect(labels).toContain("6 clients need a setting turned on");
    });

    it("draws no flag or legend when support needs no setting", async () => {
      const { labels, flags } = await draw(["supported", "supported"]);
      expect(flags).toBe(0);
      expect(labels.some((label) => label.includes("setting turned on"))).toBe(false);
    });
  });

  it("features the Not supported clients when none support it", async () => {
    const coverage = capabilityCoverage({ ...events, read: () => [] }, clients);
    expect(
      coverage.probedRows.some(({ status }) => status === "supported" || status === "partial"),
    ).toBe(false);
    expect(await cardText(coverage)).toContain("Claude");
  });

  it("keeps an unmeasured capability distinct from measured zero support", async () => {
    const unknown = capabilityCoverage(
      { ...events, read: () => undefined },
      clients,
    );
    const measured = capabilityCoverage({ ...events, read: () => [] }, clients);
    const ratio = `0 of ${unknown.probed} probed clients`;
    const unmeasuredText = await cardText(unknown);
    expect(unmeasuredText).toContain("No published client results yet.");
    expect(unmeasuredText).not.toContain(ratio);
    expect(await cardText(measured)).toEqual(
      expect.arrayContaining(["0%", ratio]),
    );
  });
});

it("describes declarations on the ui/message share card", async () => {
  const field = hostConfigField("appsCap.messageContent.image");
  const labels = await cardText(capabilityCoverage(field, clients), field.label, "");
  expect(labels).toContain("Declared");
});

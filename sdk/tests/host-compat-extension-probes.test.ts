import { describe, expect, it } from "vitest";
import {
  bundledHostCompatCatalog,
  getCatalogHost,
  getCatalogTemplate,
  hostCompatCatalogEnvelopeSchema,
  type ExtensionProbeResult,
  type HostCompatCatalog,
} from "../src/host-compat/index";

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const envelopeFor = (catalog: HostCompatCatalog) => ({
  schemaVersion: 2,
  version: 7,
  contentHash: "abc123",
  publishedAt: 1750000000000,
  catalog,
});

const partialSkills: ExtensionProbeResult = {
  extension: "skills",
  specRevision: "modelcontextprotocol/modelcontextprotocol@abc1234",
  client: { name: "claude-ai", version: "0.1.0" },
  advertised: true,
  checks: [
    { id: "advertised", required: false, outcome: "pass" },
    {
      id: "skills/get",
      required: true,
      outcome: "fail",
      note: "used resources/read",
    },
  ],
  level: "partial",
  deviations: ["Loads skills through resources/read instead of skills/get."],
  betaFlag: null,
  testedAt: "2026-12-08T12:00:00.000Z",
  runUrl: "https://prober.mcpjam.com/runs/abc",
};

function withProbe(results: unknown[]): HostCompatCatalog {
  const catalog = clone(bundledHostCompatCatalog());
  (catalog.hostsById.claude as Record<string, unknown>).extensionProbeResults =
    results;
  return catalog;
}

describe("catalog extensionProbeResults", () => {
  it("keeps probe results through a live catalog parse", () => {
    const parsed = hostCompatCatalogEnvelopeSchema.safeParse(
      envelopeFor(withProbe([partialSkills]))
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(
        parsed.data.catalog.hostsById.claude.extensionProbeResults
      ).toEqual([partialSkills]);
    }
  });

  it("fails the whole parse on an unknown level rather than guessing one", () => {
    const parsed = hostCompatCatalogEnvelopeSchema.safeParse(
      envelopeFor(withProbe([{ ...partialSkills, level: "mostly" }]))
    );
    expect(parsed.success).toBe(false);
  });

  it.each([
    ["a partial result with no deviation", { deviations: [" "] }],
    [
      "a beta result with no flag name",
      { level: "beta", deviations: [], betaFlag: "" },
    ],
    ["a result with an unparseable test date", { testedAt: "bad-date" }],
  ])("fails the parse on %s", (_label, override) => {
    const parsed = hostCompatCatalogEnvelopeSchema.safeParse(
      envelopeFor(withProbe([{ ...partialSkills, ...override }]))
    );
    expect(parsed.success).toBe(false);
  });

  it("accepts a beta result that names its flag", () => {
    const parsed = hostCompatCatalogEnvelopeSchema.safeParse(
      envelopeFor(
        withProbe([
          { ...partialSkills, level: "beta", deviations: [], betaFlag: "Labs" },
        ])
      )
    );
    expect(parsed.success).toBe(true);
  });

  it("exposes results on the host but never in the saved template", () => {
    const catalog = withProbe([partialSkills]);
    expect(getCatalogHost(catalog, "claude")?.extensionProbeResults).toEqual([
      partialSkills,
    ]);
    expect(getCatalogTemplate(catalog, "claude")).not.toHaveProperty(
      "extensionProbeResults"
    );
  });

  it("ships no probe results in the bundled snapshot until probes run", () => {
    for (const host of Object.values(bundledHostCompatCatalog().hostsById)) {
      expect(host.extensionProbeResults, host.id).toBeUndefined();
    }
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  bundledHostCompatCatalog,
  getCatalogHost,
  getCatalogTemplate,
  hostCompatCatalogEnvelopeSchema,
  proberRunUrl,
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
  runUrl: "https://prober.ignaciojimenezrocabado.workers.dev/runs/abc",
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

  function claudeResults(results: unknown[]) {
    const parsed = hostCompatCatalogEnvelopeSchema.safeParse(
      envelopeFor(withProbe(results))
    );
    expect(parsed.success).toBe(true);
    return parsed.success
      ? parsed.data.catalog.hostsById.claude.extensionProbeResults
      : undefined;
  }

  it("reads an unknown level as untested rather than guessing one", () => {
    expect(claudeResults([{ ...partialSkills, level: "mostly" }])).toEqual([
      { ...partialSkills, level: "untested" },
    ]);
  });

  it.each([
    ["an unknown extension", { extension: "mcp-quantum" }],
    ["a partial result with no deviation", { deviations: [" "] }],
    [
      "a beta result with no flag name",
      { level: "beta", deviations: [], betaFlag: "" },
    ],
    ["a result with an unparseable test date", { testedAt: "bad-date" }],
  ])("drops %s and keeps the rest of the catalog", (_label, override) => {
    const tasks = {
      ...partialSkills,
      extension: "tasks",
      level: "supported",
      deviations: [],
    };
    expect(claudeResults([{ ...partialSkills, ...override }, tasks])).toEqual([
      tasks,
    ]);
  });

  it.each([
    ["plain http", "http://prober.ignaciojimenezrocabado.workers.dev/runs/abc"],
    ["another host", "https://evil.example/runs/abc"],
    [
      "a lookalike host",
      "https://prober.ignaciojimenezrocabado.workers.dev.evil.example/runs/abc",
    ],
    ["a script URL", "javascript:alert(1)"],
    [
      "a non-run path",
      "https://prober.ignaciojimenezrocabado.workers.dev/admin",
    ],
    [
      "credentials",
      "https://user@prober.ignaciojimenezrocabado.workers.dev/runs/abc",
    ],
    ["a non-string", 42],
  ])("keeps the row but drops a run link with %s", (_label, runUrl) => {
    expect(proberRunUrl(runUrl)).toBeNull();
    expect(claudeResults([{ ...partialSkills, runUrl }])).toEqual([
      { ...partialSkills, runUrl: null },
    ]);
  });

  it("reads a run link in browsers without URL.canParse", () => {
    const NativeURL = URL;
    vi.stubGlobal(
      "URL",
      function LegacyURL(url: string | URL, base?: string | URL) {
        return new NativeURL(url, base);
      }
    );
    try {
      expect(URL.canParse).toBeUndefined();
      expect(proberRunUrl(partialSkills.runUrl)).toBe(partialSkills.runUrl);
      expect(proberRunUrl("not a url")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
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

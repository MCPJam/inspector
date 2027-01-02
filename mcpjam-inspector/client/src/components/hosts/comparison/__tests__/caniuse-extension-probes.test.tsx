import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  bundledHostCompatCatalog,
  EXTENSION_SUPPORT_LEVELS,
  type ExtensionProbeResult,
} from "@mcpjam/sdk/host-compat";
import {
  fieldDiverges,
  type HostComparisonSubject,
  type HostConfigDtoWithCatalogFacts,
} from "@/lib/host-config-field-schema";
import { buildPresetCompareEntries } from "../host-compare-presets";
import {
  CANIUSE_CAPABILITIES,
  getCaniuseCapabilityBySlug,
  getCaniuseSupportLabel,
  getCaniuseSupportLevel,
} from "../caniuse-capability-catalog";
import {
  CANIUSE_EXTENSION_FIELDS,
  extensionProbeEvidence,
  extensionSupportLevel,
  PROBE_CLOCK_SKEW_MS,
  PROBE_RUN_TTL_MS,
  readExtensionProbe,
} from "../caniuse-extension-probes";
import {
  cellPassesSupportFilter,
  getCapabilityCaveats,
  rowCoverage,
  rowPassesSupportFilter,
} from "../support-level";
import { capabilityCoverage } from "../caniuse-coverage";
import { ExtensionProbeCell } from "../caniuse-extension-cell";
import { ClientMap } from "../CaniuseClientMap";
import { createCaniuseQueries } from "../caniuse-mcp-matrix";

const [TASKS, SKILLS, EVENTS] = CANIUSE_EXTENSION_FIELDS;

function result(overrides: Partial<ExtensionProbeResult>): ExtensionProbeResult {
  return {
    extension: "tasks",
    specRevision: "modelcontextprotocol/modelcontextprotocol@abc1234",
    client: { name: "claude-ai", version: "0.1.0" },
    advertised: true,
    checks: [],
    level: "supported",
    deviations: [],
    betaFlag: null,
    testedAt: "2026-12-08T12:00:00.000Z",
    runUrl: "https://prober.ignaciojimenezrocabado.workers.dev/runs/abc",
    ...overrides,
  };
}

const presets = buildPresetCompareEntries(bundledHostCompatCatalog());
const claude = presets.subjects["preset:claude"];

function withResults(
  subject: HostComparisonSubject,
  extensionProbeResults: ExtensionProbeResult[],
): HostComparisonSubject {
  const config: HostConfigDtoWithCatalogFacts = {
    ...subject.config,
    extensionProbeResults,
  };
  return { ...subject, config };
}

describe("extension probe level mapping", () => {
  it("shows Copilot Desktop’s declaration without inventing a Tasks run", () => {
    const desktop = presets.subjects["preset:github-copilot"];
    expect(readExtensionProbe(desktop.config, "tasks")).toBeUndefined();
    expect(getCaniuseSupportLevel(TASKS, desktop.config)).toBe("supported");
    render(<ExtensionProbeCell field={TASKS} subject={desktop} />);
    expect(screen.getByText("Advertised by client")).toBeTruthy();
    expect(screen.getByText("Supported")).toBeTruthy();
    const tested = withResults(desktop, [result({ level: "partial" })]);
    expect(getCaniuseSupportLevel(TASKS, tested.config)).toBe("partial");
    const withoutDeclaration = { ...desktop.config, clientCapabilities: {} };
    expect(getCaniuseSupportLevel(TASKS, withoutDeclaration)).toBe("untested");
  });

  it("uses the Tasks declaration regardless of rendering style", () => {
    const config = {
      ...claude.config,
      clientCapabilities: { extensions: { "io.modelcontextprotocol/tasks": {} } },
    };
    expect(getCaniuseSupportLevel(TASKS, config)).toBe("supported");
    const otherStyle = { ...config, hostStyle: presets.subjects["preset:cursor"].config.hostStyle };
    expect(getCaniuseSupportLevel(TASKS, otherStyle)).toBe("supported");
    expect(getCaniuseSupportLevel(SKILLS, config)).toBe("untested");
    const denied = withResults({ ...claude, config }, [
      result({ level: "unsupported", advertised: false }),
    ]);
    expect(getCaniuseSupportLevel(TASKS, denied.config)).toBe("unsupported");
  });

  it("uses a recorded declaration when the Tasks run has no verdict", () => {
    const subject = withResults(claude, [
      result({ level: "untested", advertised: true }),
    ]);
    expect(getCaniuseSupportLevel(TASKS, subject.config)).toBe("supported");
    render(<ExtensionProbeCell field={TASKS} subject={subject} />);
    expect(screen.getByText("Advertised by client")).toBeVisible();
    expect(screen.getByText("Supported")).toBeVisible();
  });

  it("omits Work from Can I Use and comparisons", () => {
    expect(presets.subjects["preset:chatgpt-work"]).toBeUndefined();
    expect(presets.subjects["preset:chatgpt-work-desktop"]).toBeUndefined();
    expect(presets.subjects["preset:chatgpt"]).toBeDefined();
    expect(presets.subjects["preset:chatgpt-desktop"]).toBeDefined();
  });

  it.each([
    ["supported", "supported"],
    ["partial", "partial"],
    ["beta", "supported"],
    ["unsupported", "unsupported"],
    ["untested", "untested"],
  ] as const)("maps probe %s to the %s chip", (probe, chip) => {
    expect(extensionSupportLevel(result({ level: probe }))).toBe(chip);
  });

  it("reads a missing result as untested, never as not supported", () => {
    expect(extensionSupportLevel(undefined)).toBe("untested");
    expect(getCaniuseSupportLabel("untested")).toBe("Not yet tested");
  });

  it.each([
    ["supported", "Supported"],
    ["partial", "Partial"],
    ["beta", "Supported"],
    ["unsupported", "Not supported"],
    ["untested", "Not yet tested"],
  ] as const)("labels a %s extension result %s", (level, label) => {
    expect(
      getCaniuseSupportLabel(extensionSupportLevel(result({ level })), TASKS.id),
    ).toBe(label);
  });

  it("uses the newest result when a client has two for one extension", () => {
    const subject = withResults(claude, [
      result({ level: "unsupported", testedAt: "2026-11-01T00:00:00.000Z" }),
      result({ level: "supported", testedAt: "2026-12-01T00:00:00.000Z" }),
    ]);
    expect(readExtensionProbe(subject.config, "tasks")?.level).toBe("supported");
  });

  it("ignores a result dated beyond the clock-skew allowance", () => {
    const now = Date.parse("2026-12-09T00:00:00.000Z");
    const future = new Date(now + PROBE_CLOCK_SKEW_MS + 1000).toISOString();
    const skewed = new Date(now + PROBE_CLOCK_SKEW_MS - 1000).toISOString();
    const subject = withResults(claude, [
      result({ level: "supported", testedAt: "2026-12-01T00:00:00.000Z" }),
      result({ level: "unsupported", testedAt: future }),
    ]);
    expect(readExtensionProbe(subject.config, "tasks", now)?.level).toBe("supported");
    const onlyFuture = withResults(claude, [result({ testedAt: future })]);
    expect(readExtensionProbe(onlyFuture.config, "tasks", now)).toBeUndefined();
    const withinSkew = withResults(claude, [result({ testedAt: skewed })]);
    expect(readExtensionProbe(withinSkew.config, "tasks", now)).toBeDefined();
    expect(extensionProbeEvidence(result({ testedAt: future }), now)?.runUrl).toBeNull();
  });

  it("compares only the shown level when deciding a row diverges", () => {
    const early = withResults(claude, [result({ testedAt: "2026-12-01T00:00:00.000Z" })]);
    const late = withResults(presets.subjects["preset:chatgpt"], [
      result({ client: { name: "chatgpt", version: "2" }, runUrl: null }),
    ]);
    expect(fieldDiverges(TASKS, [early.config, late.config])).toBe(false);
    const unsupported = withResults(claude, [result({ level: "unsupported" })]);
    expect(fieldDiverges(TASKS, [early.config, unsupported.config])).toBe(true);
  });
});

describe("untested default", () => {
  it("lists all four extensions on caniuse with stable slugs", () => {
    const slugs = CANIUSE_CAPABILITIES.filter(({ field }) =>
      field.id.startsWith("extensions."),
    ).map(({ slug }) => slug);
    expect(slugs).toEqual([
      "mcp-tasks",
      "skills-over-mcp",
      "mcp-events",
      "client-credentials",
    ]);
    expect(getCaniuseCapabilityBySlug("mcp-tasks")?.field.label).toBe("Tasks");
  });

  it("distinguishes Copilot Tasks and Claude Code CLI Skills from untested clients", () => {
    const subjects = Object.values(presets.subjects);
    expect(subjects.length).toBeGreaterThan(0);
    for (const field of CANIUSE_EXTENSION_FIELDS) {
      if (field === EVENTS) continue;
      for (const subject of subjects) {
        expect(
          getCaniuseSupportLevel(field, subject.config),
          `${field.id} ${subject.hostId}`,
        ).toBe(
          field === TASKS && subject.hostId === "preset:github-copilot"
            ? "supported"
            : field === SKILLS && subject.hostId === "preset:claude-code"
              ? "partial"
              : "untested",
        );
      }
      const configs = subjects.map(({ config }) => config);
      if (field === TASKS) {
        expect(rowCoverage(field, configs)).toEqual({ supported: 1, total: 1 });
        expect(rowPassesSupportFilter(field, configs, "supported")).toBe(true);
        expect(capabilityCoverage(field, subjects).full).toBe(1);
        continue;
      }
      if (field === SKILLS) {
        expect(rowCoverage(field, configs)).toEqual({ supported: 0, total: 1 });
        expect(rowPassesSupportFilter(field, configs, "partial")).toBe(true);
        expect(rowPassesSupportFilter(field, configs, "supported")).toBe(false);
        expect(rowPassesSupportFilter(field, configs, "missing")).toBe(false);
        expect(capabilityCoverage(field, subjects).score).toBeNull();
        continue;
      }
      expect(rowCoverage(field, configs)).toBeNull();
      for (const mode of ["missing", "partial", "supported"] as const) {
        expect(rowPassesSupportFilter(field, configs, mode)).toBe(false);
      }
      expect(capabilityCoverage(field, subjects).score).toBeNull();
    }
  });
});

describe("support derivations with probe results", () => {
  const subjects = [
    withResults(claude, [result({ level: "supported" })]),
    withResults(presets.subjects["preset:chatgpt"], [
      result({ level: "beta", betaFlag: "Developer mode" }),
    ]),
    presets.subjects["preset:cursor"],
  ];
  const configs = subjects.map(({ config }) => config);

  it("counts a client behind a flag as supported in the coverage stat", () => {
    expect(rowCoverage(TASKS, configs)).toEqual({ supported: 2, total: 2 });
  });

  it("keeps flagged support out of the partial filter and untested in none", () => {
    expect(rowPassesSupportFilter(TASKS, configs, "partial")).toBe(false);
    expect(rowPassesSupportFilter(TASKS, configs, "missing")).toBe(false);
    expect(cellPassesSupportFilter(TASKS, configs[2], "missing")).toBe(false);
  });

  it("footnotes deviations for partial and the flag for flagged support", () => {
    const partial = withResults(claude, [
      result({ level: "partial", deviations: ["No tasks/cancel."] }),
    ]);
    expect(getCapabilityCaveats(TASKS, partial.config)).toEqual([
      "No tasks/cancel.",
    ]);
    expect(getCapabilityCaveats(TASKS, configs[1])).toEqual([
      "This feature needs Developer mode turned on.",
    ]);
  });

  it("publishes tested clients on the capability page", () => {
    const coverage = capabilityCoverage(TASKS, subjects);
    expect(coverage.published).toBe(2);
    expect(coverage.full).toBe(2);
    expect(coverage.rows.map(({ status }) => status)).toEqual([
      "supported",
      "supported",
      "untested",
    ]);
    expect(coverage.rows.map(({ evidence }) => evidence?.behindFlag)).toEqual([
      false,
      true,
      undefined,
    ]);
  });

  it("counts a client with an extension result even when its profile is not probed", () => {
    const copilot = presets.subjects["preset:copilot"];
    expect((copilot.config as HostConfigDtoWithCatalogFacts).provenance).not.toBe("probe");
    const without = capabilityCoverage(TASKS, [claude, copilot]);
    const coverage = capabilityCoverage(TASKS, [
      claude,
      withResults(copilot, [result({ level: "supported" })]),
    ]);
    expect(coverage.probed).toBe(without.probed + 1);
    expect(coverage.full).toBe(1);
    expect(coverage.published).toBe(1);
    expect(coverage.probedRows.map(({ subject }) => subject.hostId)).toContain(
      copilot.hostId,
    );
  });

  it("keeps a result for one extension off the others", () => {
    expect(getCaniuseSupportLevel(SKILLS, configs[0])).toBe("untested");
  });
});

describe("ExtensionProbeCell", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-09T00:00:00.000Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("shows an untested cell as the chip alone", () => {
    render(<ExtensionProbeCell field={TASKS} subject={claude} />);
    expect(screen.getByText("Not yet tested").closest("[data-support-level]"))
      .toHaveAttribute("data-support-level", "untested");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it.each(["mcp-events", "skills-over-mcp"])("lists %s once in MCP search", (slug) => {
    const queries = createCaniuseQueries(bundledHostCompatCatalog());
    expect(queries.searchCapabilities({ query: slug }).total).toBe(1);
  });

  it("includes interactive CLI requirements in the public Skills query", () => {
    const queries = createCaniuseQueries(bundledHostCompatCatalog());
    const { clients } = queries.getSupport({ capability: "skills-over-mcp" });
    expect(clients.find(({ name }) => name === "Claude Code")).toMatchObject({
      status: "partial",
      probe: null,
      notes: ["Beta in interactive terminal sessions on v2.1.331 and later with supported models."],
    });
  });

  it("shows partial CLI support until a Skills probe supplies a result", () => {
    const cli = withResults(presets.subjects["preset:claude-code"], []);
    const [row] = capabilityCoverage(SKILLS, [cli]).rows;
    expect(row.status).toBe("partial");
    expect(row.evidence).toBeNull();
    render(<ExtensionProbeCell field={SKILLS} subject={cli} />);
    expect(screen.queryByText("Advertised in profile")).toBeNull();
    expect(screen.getByText(/Beta in interactive terminal sessions/)).toBeVisible();
    for (const level of ["unsupported", "supported", "untested"] as const) {
      const tested = withResults(cli, [result({ extension: "skills", level })]);
      expect(getCaniuseSupportLevel(SKILLS, tested.config)).toBe(level);
    }
  });

  it("shows the Skills declaration separately from the measured verdict", () => {
    const subject = withResults(claude, [
      result({ extension: "skills", advertised: false, level: "unsupported" }),
    ]);
    render(<ExtensionProbeCell field={SKILLS} subject={subject} />);
    expect(screen.getByText("Not advertised")).toBeVisible();
    expect(screen.getByText("Not supported")).toBeVisible();
  });

  it("shows each delivery method even after an inconclusive run", () => {
    const subject = withResults(presets.subjects["preset:claude-code-desktop"], [
      result({ extension: "events", level: "untested" }),
    ]);
    render(<ExtensionProbeCell field={EVENTS} subject={subject} />);
    expect(screen.getByText("Poll - Push")).toBeVisible();
    expect(screen.getByText("Supported")).toBeVisible();
    for (const mode of ["poll", "push", "webhook"]) {
      expect(capabilityCoverage(EVENTS, [subject], mode).rows[0].status)
        .toBe(mode === "webhook" ? "unsupported" : "supported");
    }
  });

  it("shows configured delivery even before an Events run", () => {
    const subject = presets.subjects["preset:chatgpt"];
    render(<ExtensionProbeCell field={EVENTS} subject={subject} />);
    expect(screen.getByText("Webhooks")).toBeVisible();
    expect(screen.getByText("Supported")).toBeVisible();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("keeps a probe link without repeating version and date", () => {
    const subject = withResults(claude, [
      result({ level: "partial", deviations: ["No tasks/cancel."] }),
    ]);
    render(<ExtensionProbeCell field={TASKS} subject={subject} />);
    expect(screen.getByText("Partial")).toBeVisible();
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "https://prober.ignaciojimenezrocabado.workers.dev/runs/abc",
    );
    expect(screen.queryByText(/2026-12-08/)).toBeNull();
    expect(
      screen.getByRole("button", { name: /differs from the spec/ }),
    ).toBeVisible();
  });

  it("omits metadata when no run is filed", () => {
    const subject = withResults(claude, [
      result({ level: "beta", betaFlag: "Labs", runUrl: null, client: null }),
    ]);
    render(<ExtensionProbeCell field={TASKS} subject={subject} />);
    expect(screen.queryByText(/Version unknown/)).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows flagged support as Supported with a flag caveat", () => {
    const subject = withResults(claude, [
      result({ level: "beta", betaFlag: "Labs" }),
    ]);
    render(<ExtensionProbeCell field={TASKS} subject={subject} />);
    expect(screen.getByText("Supported").closest("[data-support-level]"))
      .toHaveAttribute("data-support-level", "supported");
    expect(screen.queryByText("Beta")).toBeNull();
    expect(
      screen.getByRole("button", { name: /supports this behind a flag/ }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /differs from the spec/ }),
    ).toBeNull();
  });

  it("opens the flag note on first tap and closes it on second tap", () => {
    const subject = withResults(claude, [
      result({ level: "beta", betaFlag: "Labs" }),
    ]);
    render(<ExtensionProbeCell field={TASKS} subject={subject} />);
    const flag = screen.getByRole("button", { name: /supports this behind a flag/ });
    function tap(focus = false) {
      fireEvent.pointerDown(flag, { pointerType: "touch" });
      fireEvent.pointerUp(flag, { pointerType: "touch" });
      if (focus) fireEvent.focus(flag);
      fireEvent(
        flag,
        new PointerEvent("click", {
          bubbles: true,
          cancelable: true,
          pointerType: "touch",
        }),
      );
    }

    tap(true);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Labs turned on");
    tap();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("omits untested placeholders without a run", () => {
    expect(
      extensionProbeEvidence(result({ level: "untested", runUrl: null })),
    ).toBeNull();
  });

  it("shows an Events run without counting it as a support verdict", () => {
    const run = result({ extension: "events", level: "untested" });
    const subject = withResults(claude, [run]);
    const coverage = capabilityCoverage(EVENTS, [
      subject,
      presets.subjects["preset:cursor"],
    ]);
    expect(coverage.published).toBe(0);
    expect(coverage.score).toBeNull();
    render(<ExtensionProbeCell field={EVENTS} subject={subject} />);
    expect(screen.getByText("No verdict")).toBeVisible();
    expect(screen.getByRole("link")).toHaveAttribute("href", run.runUrl);
  });

  it("puts flagged clients in Supported on the client map with a flag mark", () => {
    const subjects = [claude, presets.subjects["preset:cursor"]].map((host, i) =>
      withResults(host, [
        result({
          extension: "skills",
          level: i === 0 ? "beta" : "supported",
          betaFlag: i === 0 ? "Labs" : null,
        }),
      ]),
    );
    render(<ClientMap coverage={capabilityCoverage(SKILLS, subjects)} />);
    const supported = screen.getByRole("region", { name: "Supported" });
    expect(supported.querySelectorAll("li")).toHaveLength(2);
    expect(screen.queryByRole("region", { name: "Behind a flag" })).toBeNull();
    expect(supported.querySelectorAll("[data-behind-flag]")).toHaveLength(1);
    expect(
      screen.getByRole("img", { name: /Claude.*Behind a flag/ }),
    ).toBeInTheDocument();
  });

  it("drops the run link once the prober has expired the run", () => {
    const testedAt = Date.parse("2026-12-08T12:00:00.000Z");
    const live = extensionProbeEvidence(result({}), testedAt + PROBE_RUN_TTL_MS - 1);
    const expired = extensionProbeEvidence(result({}), testedAt + PROBE_RUN_TTL_MS);
    expect(live?.runUrl).toBe("https://prober.ignaciojimenezrocabado.workers.dev/runs/abc");
    expect(expired?.runUrl).toBeNull();
    expect(expired?.testedOn).toBe(live?.testedOn);
  });

  it("never links a run that is not on the prober", () => {
    const subject = withResults(claude, [
      result({ runUrl: "https://evil.example/runs/abc" }),
    ]);
    render(<ExtensionProbeCell field={TASKS} subject={subject} />);
    expect(screen.getByText("Supported")).toBeVisible();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("hides expired run links and dates", () => {
    vi.setSystemTime(new Date("2026-12-20T00:00:00.000Z"));
    render(<ExtensionProbeCell field={TASKS} subject={withResults(claude, [result({})])} />);
    expect(screen.queryByText(/2026-12-08/)).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

import { describe, expect, it } from "vitest";
import type { HostConfigDtoV2 } from "@/lib/client-config-v2";
import { CANIUSE_EXTENSION_FIELDS } from "../caniuse-extension-probes";
import {
  HOST_CONFIG_FIELDS,
  hostConfigField,
  type HostConfigFieldDef,
} from "@/lib/host-config-field-schema";
import {
  computeVisibleFieldIds,
  fieldMatchesQuery,
  getCapabilityCaveats,
  getSupportLevel,
  isSupportField,
  rowCoverage,
  rowPassesSupportFilter,
} from "../support-level";

function makeConfig(overrides: Partial<HostConfigDtoV2> = {}): HostConfigDtoV2 {
  return {
    id: "hc_test",
    schemaVersion: 2,
    hostStyle: "mcpjam",
    modelId: "claude-sonnet-4-6",
    systemPrompt: "",
    temperature: 0.2,
    requireToolApproval: false,
    respectToolVisibility: true,
    serverIds: [],
    optionalServerIds: [],
    connectionDefaults: { headers: {}, requestTimeout: 60_000 },
    clientCapabilities: {},
    hostContext: {},
    ...overrides,
  } as HostConfigDtoV2;
}

describe("getSupportLevel", () => {
  it("maps booleans to supported / neutral", () => {
    const f = hostConfigField("requireToolApproval");
    expect(getSupportLevel(f, makeConfig({ requireToolApproval: true }))).toBe(
      "supported",
    );
    expect(getSupportLevel(f, makeConfig({ requireToolApproval: false }))).toBe(
      "neutral",
    );
  });

  it("gives a boolean nobody measured no level", () => {
    // A catalog row that left the value out: the matrix shows "—", so the
    // list view, filters and coverage must not count it as "Off".
    const f = hostConfigField("appsCap.toolCancelled");
    const catalogRow = makeConfig({
      hostStyle: "chatgpt",
      rendersMcpApps: true,
      mcpProfile: { profileVersion: 1, apps: { mcpAppsOverrides: {} } },
    } as Partial<HostConfigDtoV2>);
    expect(getSupportLevel(f, catalogRow)).toBeNull();
  });

  it("maps tri-state undefined (Auto) to partial", () => {
    const f = hostConfigField("progressiveToolDiscovery");
    expect(getSupportLevel(f, makeConfig())).toBe("partial");
    expect(
      getSupportLevel(f, makeConfig({ progressiveToolDiscovery: true })),
    ).toBe("supported");
    expect(
      getSupportLevel(f, makeConfig({ progressiveToolDiscovery: false })),
    ).toBe("neutral");
  });

  it("maps capability presence to supported, absence to neutral", () => {
    const f = hostConfigField("capabilities.sampling");
    expect(getSupportLevel(f, makeConfig({ clientCapabilities: {} }))).toBe(
      "neutral",
    );
    expect(
      getSupportLevel(f, makeConfig({ clientCapabilities: { sampling: {} } })),
    ).toBe("supported");
  });

  it("downgrades an advertised capability with listChanged:false to partial", () => {
    const f = hostConfigField("capabilities.roots");
    expect(
      getSupportLevel(
        f,
        makeConfig({ clientCapabilities: { roots: { listChanged: false } } }),
      ),
    ).toBe("partial");
  });

  it("returns null for scalar/data fields", () => {
    expect(
      getSupportLevel(hostConfigField("modelId"), makeConfig()),
    ).toBeNull();
    expect(
      getSupportLevel(hostConfigField("temperature"), makeConfig()),
    ).toBeNull();
  });
});

describe("rowCoverage", () => {
  it("counts supported hosts over total for a capability row", () => {
    const f = hostConfigField("capabilities.sampling");
    const configs = [
      makeConfig({ clientCapabilities: { sampling: {} } }),
      makeConfig({ clientCapabilities: {} }),
    ];
    expect(rowCoverage(f, configs)).toEqual({ supported: 1, total: 2 });
  });

  it("returns null for scalar rows", () => {
    expect(rowCoverage(hostConfigField("modelId"), [makeConfig()])).toBeNull();
  });
});

describe("rowPassesSupportFilter", () => {
  const sampling = hostConfigField("capabilities.sampling");
  const allAdvertise = [
    makeConfig({ clientCapabilities: { sampling: {} } }),
    makeConfig({ clientCapabilities: { sampling: {} } }),
  ];
  const oneMissing = [
    makeConfig({ clientCapabilities: { sampling: {} } }),
    makeConfig({ clientCapabilities: {} }),
  ];

  it("passes everything under 'all'", () => {
    expect(rowPassesSupportFilter(sampling, oneMissing, "all")).toBe(true);
    expect(
      rowPassesSupportFilter(hostConfigField("modelId"), oneMissing, "all"),
    ).toBe(true);
  });

  it("'missing' keeps rows not supported by every host", () => {
    expect(rowPassesSupportFilter(sampling, oneMissing, "missing")).toBe(true);
    expect(rowPassesSupportFilter(sampling, allAdvertise, "missing")).toBe(
      false,
    );
  });

  it("'supported' keeps rows supported by every host", () => {
    expect(rowPassesSupportFilter(sampling, allAdvertise, "supported")).toBe(
      true,
    );
    expect(rowPassesSupportFilter(sampling, oneMissing, "supported")).toBe(
      false,
    );
  });

  it("hides scalar rows under any non-'all' filter", () => {
    expect(
      rowPassesSupportFilter(hostConfigField("modelId"), oneMissing, "missing"),
    ).toBe(false);
  });
});

describe("getSupportLevel — enum with support map", () => {
  const enumField = {
    id: "x",
    section: "apps",
    subsection: "x",
    label: "x",
    path: "x",
    kind: {
      kind: "enum",
      support: {
        all: "supported",
        "fullscreen-only": "partial",
        none: "neutral",
      },
    },
    read: (cfg) => (cfg as { _v?: string })._v,
  } as unknown as HostConfigFieldDef;

  it("maps enum values via the support table", () => {
    expect(getSupportLevel(enumField, { _v: "all" } as never)).toBe(
      "supported",
    );
    expect(getSupportLevel(enumField, { _v: "fullscreen-only" } as never)).toBe(
      "partial",
    );
    expect(getSupportLevel(enumField, { _v: "none" } as never)).toBe("neutral");
  });

  it("returns null for an enum without a support map (plain text)", () => {
    expect(
      getSupportLevel(hostConfigField("mcpProtocolVersion"), makeConfig()),
    ).toBeNull();
  });
});

describe("getSupportLevel — mode-set", () => {
  const modeSetField = {
    id: "m",
    section: "apps",
    subsection: "m",
    label: "m",
    path: "m",
    kind: { kind: "mode-set", modes: ["inline", "fullscreen", "pip"] },
    read: (cfg) => (cfg as { _m?: string[] })._m,
  } as unknown as HostConfigFieldDef;

  it("is support-shaped (joins coverage/filters/list view)", () => {
    expect(isSupportField(modeSetField)).toBe(true);
  });

  it("aggregates the mode set into a single level", () => {
    expect(
      getSupportLevel(modeSetField, {
        _m: ["inline", "fullscreen", "pip"],
      } as never),
    ).toBe("supported");
    expect(
      getSupportLevel(modeSetField, { _m: ["inline", "fullscreen"] } as never),
    ).toBe("partial");
    expect(getSupportLevel(modeSetField, { _m: ["inline"] } as never)).toBe(
      "neutral",
    );
  });

  it("counts any mode when nothing is baseline, as for Event delivery", () => {
    const events = hostConfigField("eventsDeliveryModes");
    const withEvents = (modes: Record<string, true>) =>
      makeConfig({
        mcpProfile: {
          profileVersion: 1,
          extensions: { "com.mcpjam/events": modes },
        },
      } as never);
    expect(getSupportLevel(events, withEvents({ webhook: true }))).toBe(
      "partial",
    );
    expect(
      getSupportLevel(
        events,
        withEvents({ poll: true, push: true, webhook: true }),
      ),
    ).toBe("supported");
    expect(getSupportLevel(events, withEvents({}))).toBe("neutral");
  });

  it("counts declared-mode membership, ignoring duplicates and unknowns", () => {
    // Matches the matrix cell's Set check: dup inline + unknown 'foo' is still
    // only one declared mode present → neutral (not "supported" by length).
    expect(
      getSupportLevel(modeSetField, {
        _m: ["inline", "inline", "foo"],
      } as never),
    ).toBe("neutral");
  });
});

describe("exploded effective capability rows", () => {
  it("resolves effective MCP Apps dimensions to booleans (chip-shaped)", () => {
    const level = getSupportLevel(
      hostConfigField("appsCap.openLinks"),
      makeConfig({ hostStyle: "claude" }),
    );
    expect(level === "supported" || level === "neutral").toBe(true);
  });

  it("registers a sandbox permission row per permission", () => {
    expect(hostConfigField("sandboxPerm.camera").label).toBe("camera");
    expect(
      getSupportLevel(hostConfigField("sandboxPerm.camera"), makeConfig()),
    ).toBe("neutral");
  });
});

describe("fieldMatchesQuery / computeVisibleFieldIds", () => {
  it("matches a field by label substring", () => {
    expect(fieldMatchesQuery(hostConfigField("temperature"), "temp")).toBe(
      true,
    );
    expect(fieldMatchesQuery(hostConfigField("temperature"), "zzz")).toBe(
      false,
    );
  });

  it("matches fields by subsection name", () => {
    expect(
      fieldMatchesQuery(hostConfigField("capabilities.roots"), "supported"),
    ).toBe(true);
  });

  it("narrows visible ids by search query", () => {
    const all = computeVisibleFieldIds({
      configs: [makeConfig()],
      divergingOnly: false,
      supportFilter: "all",
      searchQuery: "",
    });
    const narrowed = computeVisibleFieldIds({
      configs: [makeConfig()],
      divergingOnly: false,
      supportFilter: "all",
      searchQuery: "temperature",
    });
    expect(narrowed.has("temperature")).toBe(true);
    expect(narrowed.has("modelId")).toBe(false);
    expect(narrowed.size).toBeLessThan(all.size);
  });

  describe("a row restored from ?capability=", () => {
    const fields = [...HOST_CONFIG_FIELDS, ...CANIUSE_EXTENSION_FIELDS];
    const visible = (args: {
      searchQuery: string;
      capabilityFieldId?: string | null;
      divergingOnly?: boolean;
    }) =>
      computeVisibleFieldIds({
        fields,
        configs: [makeConfig(), makeConfig()],
        divergingOnly: args.divergingOnly ?? false,
        supportFilter: "all",
        searchQuery: args.searchQuery,
        capabilityFieldId: args.capabilityFieldId,
      });

    it.each([
      ["Events", "extensions.events", "eventsDeliveryModes"],
      ["Skills over MCP", "extensions.skills", "capabilities.skillsExtension"],
    ])("shows only the %s row", (label, id, overlapping) => {
      expect([...visible({ searchQuery: label, capabilityFieldId: id })]).toEqual([id]);
      // The same text typed in the box still matches every row it names.
      const typed = visible({ searchQuery: label });
      expect(typed.has(id)).toBe(true);
      expect(typed.has(overlapping)).toBe(true);
    });

    it("falls back to text matching when the filters hide the restored row", () => {
      // Event delivery differs between the two clients; the Events extension
      // row (no probe results on either) does not.
      const delivery = {
        ...hostConfigField("eventsDeliveryModes"),
        read: (cfg: HostConfigDtoV2) => cfg.id,
      };
      const shown = computeVisibleFieldIds({
        fields: [delivery, ...CANIUSE_EXTENSION_FIELDS],
        configs: [makeConfig(), makeConfig({ id: "hc_other" })],
        divergingOnly: true,
        supportFilter: "all",
        searchQuery: "Events",
        capabilityFieldId: "extensions.events",
      });
      expect([...shown]).toEqual(["eventsDeliveryModes"]);
    });
  });
});

describe("getCapabilityCaveats", () => {
  it("flags an advertised capability without list-changed support", () => {
    const f = hostConfigField("capabilities.roots");
    const caveats = getCapabilityCaveats(
      f,
      makeConfig({ clientCapabilities: { roots: { listChanged: false } } }),
    );
    expect(caveats.length).toBeGreaterThanOrEqual(1);
    expect(caveats[0]).toMatch(/list-changed/i);
  });

  it("returns no caveats for a clean empty capability", () => {
    const f = hostConfigField("capabilities.sampling");
    expect(
      getCapabilityCaveats(
        f,
        makeConfig({ clientCapabilities: { sampling: {} } }),
      ),
    ).toEqual([]);
  });

  it.each([
    [{ form: {} }, "Advertises form elicitation."],
    [{ form: {}, url: {} }, "Advertises form and URL elicitation."],
  ])("describes the advertised elicitation modes", (elicitation, message) => {
    expect(getCapabilityCaveats(
      hostConfigField("capabilities.elicitation"),
      makeConfig({ clientCapabilities: { elicitation } }),
    )).toEqual([message]);
  });
});

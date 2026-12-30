import { bundledHostCompatCatalog } from "@mcpjam/sdk/host-compat";
import { buildPresetCompareEntries } from "../host-compare-presets";
import { describe, expect, it } from "vitest";
import {
  CANIUSE_CAPABILITIES,
  PUBLIC_CAN_I_USE_INLINE_PRESET_IDS,
  sortCaniusePresetHosts,
  CLIENT_COMPARE_FIELDS,
  PUBLIC_CAN_I_USE_FIELDS,
  buildCaniuseCapabilityPath,
  getCaniuseCapabilityForField,
  getCaniuseCapabilityBySlug,
  getCaniuseSupportLabel,
  getCaniuseSupportLevel,
  caniuseFieldHasPresetData,
  caniuseFieldsWithData,
  clientCompareFieldsWithData,
  publicCaniuseFieldsWithData,
} from "../caniuse-capability-catalog";
import { emptyHostConfigInputV2 } from "@/lib/client-config-v2";
import {
  hostConfigField,
  type HostComparisonSubject,
} from "@/lib/host-config-field-schema";

describe("caniuse capability catalog", () => {
  it("preserves the model filter URL and reads widget results independently", () => {
    const model = hostConfigField("respectToolVisibility");
    const widget = hostConfigField("blockModelOnlyCalls");
    expect(getCaniuseCapabilityForField(model)?.slug).toBe("respect-tool-visibility");
    expect(PUBLIC_CAN_I_USE_FIELDS).toContain(widget);
    const { subjects } = buildPresetCompareEntries(bundledHostCompatCatalog());
    const config = Object.values(subjects)[0]!.config;
    expect(publicCaniuseFieldsWithData(subjects)).toContain(widget);
    expect(getCaniuseSupportLevel(widget, config)).toBe("untested");
    expect(widget.read(emptyHostConfigInputV2())).toBe(true);
    for (const value of [true, false]) {
      const measured = {
        ...config,
        respectToolVisibility: !value,
        mcpProfile: { profileVersion: 1 as const, apps: { blockModelOnlyCalls: value } },
      };
      expect(getCaniuseSupportLevel(widget, measured)).toBe(value ? "supported" : "neutral");
      expect(model.read(measured)).toBe(!value);
    }
  });

  it("publishes both context directions and only reports measured delivery", () => {
    const { subjects } = buildPresetCompareEntries(bundledHostCompatCatalog());
    const acceptance = hostConfigField("appsCap.updateModelContext");
    const delivery = hostConfigField("appsCap.contextDelivery");
    expect(acceptance.label).toBe("ui/update-model-context (widget → host)");
    expect(delivery.label).toBe("ui/update-model-context (host → model)");
    expect(getCaniuseCapabilityBySlug("mcp-apps-update-model-context")?.field).toBe(acceptance);
    expect(getCaniuseCapabilityBySlug("mcp-apps-context-delivery")?.field).toBe(delivery);
    expect(publicCaniuseFieldsWithData({})).toContain(delivery);
    expect(clientCompareFieldsWithData({})).toContain(delivery);
    const { config } = subjects["preset:claude"];
    const profile = (contextDelivery?: boolean) => ({
      ...config,
      mcpProfile: {
        profileVersion: 1 as const,
        apps: { mcpAppsOverrides: { updateModelContext: true, contextDelivery } },
      },
    });
    expect(acceptance.read(profile(false))).toBe(true);
    expect(getCaniuseSupportLevel(delivery, profile())).toBe("untested");
    expect(getCaniuseSupportLevel(delivery, profile(false))).toBe("neutral");
    expect(getCaniuseSupportLevel(delivery, profile(true))).toBe("supported");
  });

  it("reports only measured widget listing support, independently of reads", () => {
    const field = hostConfigField("appsCap.serverResourcesList");
    expect(field.label).toBe("resources/list(from widget)");
    expect(field.description).toBe("Can a widget list the resources available on its MCP server?");
    expect(getCaniuseCapabilityBySlug("mcp-apps-widget-resource-listing")?.field).toBe(field);
    expect(PUBLIC_CAN_I_USE_FIELDS[PUBLIC_CAN_I_USE_FIELDS.indexOf(field) - 1].id)
      .toBe("appsCap.serverResources");
    const { subjects } = buildPresetCompareEntries(bundledHostCompatCatalog());
    expect(publicCaniuseFieldsWithData(subjects)).toContain(field);
    const { config } = subjects["preset:claude"];
    for (const [listing, expected] of [
      [true, "Supported"],
      [false, "Not supported"],
      [undefined, "Not yet tested"],
    ] as const) {
      const level = getCaniuseSupportLevel(field, {
        ...config,
        mcpProfile: {
          profileVersion: 1,
          apps: { mcpAppsOverrides: {
            serverResources: !listing,
            ...(listing === undefined ? {} : { serverResourcesList: listing }),
          } },
        },
      });
      expect(getCaniuseSupportLabel(level)).toBe(expected);
    }
  });

  it("shows measured message declarations independently of emulation defaults", () => {
    const { subjects } = buildPresetCompareEntries(bundledHostCompatCatalog());
    for (const [key, label] of [
      ["text", "Text"], ["image", "Image"], ["audio", "Audio"],
      ["resource", "Embedded resource"], ["resourceLink", "Resource link"],
    ]) {
      const field = hostConfigField(`appsCap.messageContent.${key}`);
      expect(field.label).toBe(`ui/message (${label})`);
      const slug = getCaniuseCapabilityForField(field)?.slug;
      expect(getCaniuseCapabilityBySlug(slug)?.field).toBe(field);
      const result = (id: string) => getCaniuseSupportLabel(
        getCaniuseSupportLevel(field, subjects[`preset:${id}`].config), field.id
      );
      expect(result("chatgpt")).toBe(key === "audio" ? "Undeclared" : "Declared");
      expect(result("claude")).toBe(key === "text" ? "Declared" : "Undeclared");
      expect(result("cursor")).toBe("Undeclared");
      expect(result("grokbot")).toBe("Unverified");
    }
  });

  it("keeps frame nesting results separate from iframe origin and missing data", () => {
    const { subjects } = buildPresetCompareEntries(bundledHostCompatCatalog());
    const field = hostConfigField("sandbox.doubleIframed");
    expect(getCaniuseCapabilityBySlug("double-iframed")?.field).toBe(field);
    for (const [id, result] of [
      ["chatgpt", "Yes"],
      ["goose", "Yes"],
      ["mcpjam", "Yes"],
      ["chatgpt-desktop", "No"],
      ["codex", "No"],
      ["github-copilot", "No"],
      ["grokbot", "Not yet tested"],
      ["mistral", "Not yet tested"],
    ]) {
      const level = getCaniuseSupportLevel(field, subjects[`preset:${id}`].config);
      expect(getCaniuseSupportLabel(level, field.id), id).toBe(result);
    }
  });

  it("reports all three storage APIs on GitHub Copilot Desktop", () => {
    const { subjects } = buildPresetCompareEntries(bundledHostCompatCatalog());
    const { config } = subjects["preset:github-copilot"];
    for (const api of ["localStorage", "sessionStorage", "indexedDB"]) {
      const field = hostConfigField(`sandbox.browserStorage.${api}`);
      expect(getCaniuseSupportLevel(field, config)).toBe("supported");
    }
  });

  it("shows verified Goose widget behavior in the public fallback", () => {
    const { subjects } = buildPresetCompareEntries(bundledHostCompatCatalog());
    const { config } = subjects["preset:goose"];
    for (const id of [
      "appsCap.serverTools",
      "appsCap.hostContextChanged",
      "appsCap.message",
      "sandbox.sameOriginAppIframe",
      "toolResult.structuredContent",
      "toolResult.content.text",
      "toolResult.content.image",
      "toolResult.content.audio",
      "toolResult.content.resource",
      "toolResult.content.resourceLink",
    ]) {
      const field = hostConfigField(id);
      expect(PUBLIC_CAN_I_USE_FIELDS).toContain(field);
      const level = getCaniuseSupportLevel(field, config);
      expect(getCaniuseSupportLabel(level, id), id).toBe(
        id === "sandbox.sameOriginAppIframe" ? "Yes" : "Supported"
      );
    }
  });

  it("includes stable public capability slugs", () => {
    expect(getCaniuseCapabilityBySlug("sampling")?.field.id).toBe(
      "capabilities.sampling"
    );
    expect(getCaniuseCapabilityBySlug("elicitation")?.field.id).toBe(
      "capabilities.elicitation"
    );
    expect(getCaniuseCapabilityBySlug("roots")?.field.id).toBe(
      "capabilities.roots"
    );
    // The UI extension row, first in the MCP Apps section.
    expect(getCaniuseCapabilityBySlug("ui-extension")?.field.id).toBe(
      "capabilities.uiExtension"
    );
    expect(
      getCaniuseCapabilityBySlug("mcp-apps-available-display-modes")?.field.id
    ).toBe("appsCap.availableDisplayModes");
    expect(
      getCaniuseCapabilityForField(hostConfigField("capabilities.elicitation"))
        ?.slug
    ).toBe("elicitation");
  });

  it("reads user verification independently of form and URL elicitation", () => {
    const field = hostConfigField("capabilities.userVerification");
    expect(getCaniuseCapabilityBySlug("user-verification")?.field).toBe(field);
    const { subjects } = buildPresetCompareEntries(bundledHostCompatCatalog());
    expect(publicCaniuseFieldsWithData(subjects)).toContain(field);
    for (const id of ["codex", "chatgpt", "chatgpt-desktop"]) {
      const { config } = subjects[`preset:${id}`];
      expect(getCaniuseSupportLevel(field, config), id).toBe("supported");
    }

    const config = subjects["preset:codex"].config;
    for (const userVerification of [undefined, false, null, []]) {
      const clientCapabilities = {
        elicitation: { form: {}, url: {} },
        extensions: { "openai/elicitation": { form: {}, userVerification } },
      };
      expect(getCaniuseSupportLevel(field, { ...config, clientCapabilities })).toBe(
        "neutral"
      );
    }
  });

  it("includes every CSP subtype as its own capability row", () => {
    const ids = PUBLIC_CAN_I_USE_FIELDS.map((field) => field.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "appsCap.cspConnectDomains.fetch",
        "appsCap.cspConnectDomains.xhr",
        "appsCap.cspConnectDomains.websocket",
        "appsCap.cspResourceDomains.script",
        "appsCap.cspResourceDomains.stylesheet",
        "appsCap.cspResourceDomains.image",
        "appsCap.cspResourceDomains.font",
        "appsCap.cspResourceDomains.media",
        "appsCap.cspFrameDomains",
        "appsCap.cspBaseUriDomains",
      ])
    );
  });

  it("includes the widget tool-result and sandbox storage probe rows", () => {
    const ids = PUBLIC_CAN_I_USE_FIELDS.map((field) => field.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "toolResult.structuredContent",
        "toolResult.content.text",
        "toolResult.content.resourceLink",
        "sandbox.browserStorage.localStorage",
        "sandbox.browserStorage.sessionStorage",
        "sandbox.browserStorage.indexedDB",
      ])
    );

    const config = emptyHostConfigInputV2() as never;
    expect(
      getCaniuseSupportLevel(
        hostConfigField("toolResult.structuredContent"),
        config
      )
    ).toBe("untested");
    expect(getCaniuseSupportLabel("untested")).toBe("Not yet tested");
  });

  it("reads a value a catalog row left out as not yet tested", () => {
    // The page would otherwise show the client style's default, a guess.
    const catalogRow = {
      ...emptyHostConfigInputV2(),
      hostStyle: "chatgpt",
      rendersMcpApps: true,
      mcpProfile: {
        profileVersion: 1,
        apps: { mcpAppsOverrides: { toolInputPartial: true } },
      },
    } as never;
    expect(
      getCaniuseSupportLevel(hostConfigField("appsCap.toolInputPartial"), catalogRow)
    ).toBe("supported");
    for (const id of [
      "blockModelOnlyCalls",
      "appsCap.toolCancelled",
      "appsCap.widgetDisplayModeRequests",
      "modelVisibleMcpToolResults.directContent.image",
      "mcpToolResultImageRendering.directContent.image",
    ]) {
      expect(getCaniuseSupportLevel(hostConfigField(id), catalogRow), id).toBe(
        "untested"
      );
    }
  });

  it("publishes Event delivery, unknown until a client's modes are saved", () => {
    const ids = PUBLIC_CAN_I_USE_FIELDS.map((field) => field.id);
    expect(ids).toContain("eventsDeliveryModes");

    const field = hostConfigField("eventsDeliveryModes");
    const withEvents = (events: unknown) =>
      ({
        ...emptyHostConfigInputV2(),
        hostStyle: "chatgpt",
        mcpProfile: {
          profileVersion: 1,
          extensions: { "com.mcpjam/events": events },
        },
      }) as never;

    expect(getCaniuseSupportLevel(field, withEvents({ webhook: true }))).toBe(
      "partial",
    );
    expect(getCaniuseSupportLevel(field, withEvents({}))).toBe("neutral");
    // ChatGPT's style default is webhook, but nothing saved is no reading.
    expect(
      getCaniuseSupportLevel(field, {
        ...emptyHostConfigInputV2(),
        hostStyle: "chatgpt",
      } as never),
    ).toBe("untested");
  });

  it("publishes pagination as a yes/no row, unknown until probed", () => {
    const ids = PUBLIC_CAN_I_USE_FIELDS.map((field) => field.id);
    expect(ids).toContain("paginationTraversal");

    const field = hostConfigField("paginationTraversal");
    const withValue = (value: string) =>
      ({
        ...emptyHostConfigInputV2(),
        mcpProfile: { profileVersion: 1, paginationTraversal: value },
      }) as never;

    // Binary by design: a client either follows nextCursor or stops at page
    // one. There is no partial state to render.
    expect(getCaniuseSupportLevel(field, withValue("full"))).toBe("supported");
    expect(getCaniuseSupportLevel(field, withValue("firstPageOnly"))).toBe(
      "unsupported"
    );

    // A host nobody probed must never be published as failing.
    expect(
      getCaniuseSupportLevel(field, emptyHostConfigInputV2() as never)
    ).toBe("untested");
  });

  it("publishes the same-origin app iframe as a yes/no row, unknown until probed", () => {
    expect(
      getCaniuseCapabilityBySlug("same-origin-app-iframe")?.field.id
    ).toBe("sandbox.sameOriginAppIframe");

    const field = hostConfigField("sandbox.sameOriginAppIframe");
    expect(field.label).toBe("Same-origin app iframe");
    const withValue = (value: boolean) =>
      ({
        ...emptyHostConfigInputV2(),
        mcpProfile: {
          profileVersion: 1,
          apps: { sandbox: { sameOriginAppIframe: value } },
        },
      }) as never;

    expect(getCaniuseSupportLevel(field, withValue(true))).toBe("supported");
    // The app runs in an opaque origin.
    expect(getCaniuseSupportLevel(field, withValue(false))).toBe("neutral");
    // A host nobody probed must never be published as one or the other.
    expect(
      getCaniuseSupportLevel(field, emptyHostConfigInputV2() as never)
    ).toBe("untested");

    // An opaque origin is a sandboxing choice, not a missing feature.
    expect(getCaniuseSupportLabel("supported", field.id)).toBe("Yes");
    expect(getCaniuseSupportLabel("neutral", field.id)).toBe("No");
    expect(getCaniuseSupportLabel("untested", field.id)).toBe("Not yet tested");
    // Other rows keep their labels.
    expect(getCaniuseSupportLabel("neutral")).toBe("Not supported");
  });

  it("excludes config-only fields from public capability pages", () => {
    const ids = PUBLIC_CAN_I_USE_FIELDS.map((field) => field.id);
    expect(ids).not.toContain("modelId");
    expect(ids).not.toContain("temperature");
    expect(ids).not.toContain("systemPrompt");
    expect(ids).not.toContain("requireToolApproval");
    expect(ids).not.toContain("clientInfo.name");
    expect(ids).not.toContain("connectionDefaults.headers");
    expect(ids).not.toContain("connectionDefaults.requestTimeout");
  });

  it("keeps client compare aligned except for protocol version and public evidence", () => {
    const expectedIds = [
      ...PUBLIC_CAN_I_USE_FIELDS.filter(
        (field) => field.kind.kind !== "model-visibility",
      ).map((field) => field.id),
      "mcpProtocolVersion"
    ].sort();
    const compareIds = CLIENT_COMPARE_FIELDS.map((field) => field.id).sort();

    expect(compareIds).toEqual(expectedIds);
  });

  it("replaces the advertised Skills and Event delivery rows with the probe rows", () => {
    const labels = CANIUSE_CAPABILITIES.map(({ field }) => field.label);
    expect(labels.filter((label) => label.startsWith("Skills over MCP"))).toEqual([
      "Skills over MCP",
    ]);
    expect(labels).not.toContain("Event delivery");
    expect(labels.some((label) => /advertised/i.test(label))).toBe(false);
    for (const [slug, fieldId, replacement] of [
      ["skills-extension", "capabilities.skillsExtension", "skills-over-mcp"],
      ["event-delivery", "eventsDeliveryModes", "mcp-events"],
    ]) {
      expect(getCaniuseCapabilityBySlug(slug)?.slug).toBe(replacement);
      expect(getCaniuseCapabilityForField(hostConfigField(fieldId))?.slug).toBe(
        replacement
      );
    }
  });

  it("keeps slugs unique and path-safe", () => {
    const slugs = CANIUSE_CAPABILITIES.map((capability) => capability.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    expect(slugs.every((slug) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug))).toBe(
      true
    );
    expect(buildCaniuseCapabilityPath("sampling")).toBe(
      "/capabilities/sampling"
    );
  });

});

describe("unmeasured rows stay off the public surface", () => {
  const legacyField = hostConfigField("toolCallCancellation.legacy");
  const modernField = hostConfigField("toolCallCancellation.modern");

  const subjectWith = (
    toolCallCancellation?: { legacy?: boolean; modern?: boolean }
  ): Record<string, HostComparisonSubject> => ({
    "preset:claude": {
      hostName: "Claude",
      config: {
        ...emptyHostConfigInputV2(),
        id: "preset:claude",
        schemaVersion: 2,
        mcpProfile: {
          profileVersion: 1,
          ...(toolCallCancellation !== undefined
            ? { toolCallCancellation }
            : {}),
        },
      },
    } as HostComparisonSubject,
  });

  it("hides a field no published host carries a value for", () => {
    for (const field of [legacyField, modernField]) {
      expect(caniuseFieldHasPresetData(field, subjectWith())).toBe(false);
      expect(publicCaniuseFieldsWithData(subjectWith())).not.toContain(field);
      expect(clientCompareFieldsWithData(subjectWith())).not.toContain(field);
    }
  });

  it("shows it as soon as one host has a value", () => {
    // One real host is the whole bar — the row exists to be compared, and a
    // single measured column already answers the question for that host.
    const measured = subjectWith({ legacy: false });
    expect(caniuseFieldHasPresetData(legacyField, measured)).toBe(true);
    expect(publicCaniuseFieldsWithData(measured)).toContain(legacyField);
  });

  it("gates the two eras independently", () => {
    // A 2025-only measurement must not publish a 2026 row nobody has probed:
    // the eras are separate questions with separate evidence.
    const legacyOnly = subjectWith({ legacy: false });
    expect(caniuseFieldHasPresetData(modernField, legacyOnly)).toBe(false);
    expect(publicCaniuseFieldsWithData(legacyOnly)).not.toContain(modernField);
  });

  it("reads an unmeasured host as not-yet-tested rather than unsupported", () => {
    // The enum would otherwise resolve to "neutral", which renders as "Not
    // supported" — publishing a claim about a host nobody probed.
    const config = subjectWith()["preset:claude"]!.config;
    for (const field of [legacyField, modernField]) {
      expect(getCaniuseSupportLevel(field, config)).toBe("untested");
    }
    expect(getCaniuseSupportLabel("untested")).toBe("Not yet tested");
  });
});

describe("mid-session sign-in rows", () => {
  const AUTH_FIELD_IDS = [
    "unauthorizedChallenge",
    "unauthorizedChallengeTrigger",
    "toolResultAuthChallenge",
    "toolResultAuthChallengeTrigger",
  ];
  const withProfile = (profile: Record<string, string>) =>
    ({
      ...emptyHostConfigInputV2(),
      mcpProfile: { profileVersion: 1, ...profile },
    }) as never;

  it("stays off the public capability pages and Compare until measured", () => {
    // The preset values come from vendor docs, not a probe, and a capability
    // page stamps every column "Last verified".
    const publicIds = PUBLIC_CAN_I_USE_FIELDS.map((field) => field.id);
    const compareIds = CLIENT_COMPARE_FIELDS.map((field) => field.id);
    for (const id of AUTH_FIELD_IDS) {
      expect(publicIds).not.toContain(id);
      expect(compareIds).not.toContain(id);
      expect(getCaniuseCapabilityForField(hostConfigField(id))).toBeNull();
    }
  });

  it("reads an action as a support level, unknown until measured", () => {
    for (const id of ["unauthorizedChallenge", "toolResultAuthChallenge"]) {
      const field = hostConfigField(id);
      expect(getCaniuseSupportLevel(field, withProfile({ [id]: "prompt" }))).toBe(
        "supported"
      );
      expect(getCaniuseSupportLevel(field, withProfile({ [id]: "notify" }))).toBe(
        "partial"
      );
      expect(
        getCaniuseSupportLevel(field, withProfile({ [id]: "passthrough" }))
      ).toBe("unsupported");
      // Absent is a real default for the emulator, but not a fact about a
      // host nobody measured.
      expect(getCaniuseSupportLevel(field, withProfile({}))).toBe("untested");
    }
  });
});

describe("sortCaniusePresetHosts", () => {
  // Client Compare shows the same preset chips as caniuse.dev and now sorts
  // them the same way. The ranking is a deliberate reading order — vendors
  // grouped, VS Code and Slackbot pinned rightmost — so two pages showing the
  // same clients in different sequences was needless friction.
  it("puts ranked presets in the catalog's order", () => {
    const shuffled = [
      { hostId: "preset:slack" },
      { hostId: "preset:claude" },
      { hostId: "preset:cursor" },
      { hostId: "preset:chatgpt" },
    ];
    expect(sortCaniusePresetHosts(shuffled).map((h) => h.hostId)).toEqual([
      "preset:claude",
      "preset:chatgpt",
      "preset:cursor",
      "preset:slack",
    ]);
  });

  it("keeps unranked hosts after the ranked ones, in their original order", () => {
    // Live hosts a user created are not in the rank list. They must not be
    // reshuffled among themselves just because they sort to the same bucket.
    const mixed = [
      { hostId: "h_zeta" },
      { hostId: "preset:vscode" },
      { hostId: "h_alpha" },
      { hostId: "preset:claude" },
    ];
    expect(sortCaniusePresetHosts(mixed).map((h) => h.hostId)).toEqual([
      "preset:claude",
      "preset:vscode",
      "h_zeta",
      "h_alpha",
    ]);
  });

  it("does not mutate its input", () => {
    const input = [{ hostId: "preset:slack" }, { hostId: "preset:claude" }];
    sortCaniusePresetHosts(input);
    expect(input.map((h) => h.hostId)).toEqual([
      "preset:slack",
      "preset:claude",
    ]);
  });

  it("ranks every id it lists", () => {
    const ranked = PUBLIC_CAN_I_USE_INLINE_PRESET_IDS.map((hostId) => ({
      hostId,
    }));
    expect(sortCaniusePresetHosts([...ranked].reverse())).toEqual(ranked);
  });
});

describe("app tools and WebMCP rows", () => {
  const ids = ["webmcp", "appTools.mcpApps", "appTools.webmcp"] as const;
  const subjects = (
    mcpProfile: Record<string, unknown> = {},
  ): Record<string, HostComparisonSubject> => ({
    "preset:claude": {
      hostName: "Claude",
      config: {
        ...emptyHostConfigInputV2(),
        id: "preset:claude",
        schemaVersion: 2,
        mcpProfile: { profileVersion: 1, ...mcpProfile },
      },
    } as HostComparisonSubject,
  });

  it("has public slugs", () => {
    expect(getCaniuseCapabilityBySlug("web-mcp")?.field.id).toBe("webmcp");
    expect(getCaniuseCapabilityBySlug("app-tools-mcp-apps")?.field.id).toBe(
      "appTools.mcpApps",
    );
    expect(getCaniuseCapabilityBySlug("app-tools-web-mcp")?.field.id).toBe(
      "appTools.webmcp",
    );
  });

  it("stays hidden until a published client has a value", () => {
    for (const id of ids) {
      const field = hostConfigField(id);
      expect(caniuseFieldHasPresetData(field, subjects())).toBe(false);
      expect(publicCaniuseFieldsWithData(subjects())).not.toContain(field);
      expect(clientCompareFieldsWithData(subjects())).not.toContain(field);
    }
  });

  it.each([
    { expected: [], profile: {} },
    { expected: ["webmcp"], profile: { webmcp: true } },
    {
      expected: ["appTools.mcpApps"],
      profile: { apps: { appTools: { mcpApps: false } } },
    },
    {
      expected: ["appTools.webmcp"],
      profile: { apps: { appTools: { webmcp: true } } },
    },
  ])(
    "ignores MCPJam and shows only external measurements $expected",
    ({ profile, expected }) => {
      const { mcpjam, claude } = bundledHostCompatCatalog().hostsById;
      const { subjects: presets } = buildPresetCompareEntries({
        hostsById: {
          mcpjam: {
            ...mcpjam,
            mcpProfile: {
              profileVersion: 1,
              webmcp: true,
              apps: { appTools: { mcpApps: true, webmcp: false } },
            },
          },
          claude: {
            ...claude,
            unconfirmedTools: undefined,
            mcpProfile: { profileVersion: 1, ...profile },
          },
        },
      });
      for (const visible of [
        caniuseFieldsWithData,
        publicCaniuseFieldsWithData,
        clientCompareFieldsWithData,
      ]) {
        const fields = visible(presets);
        expect(
          ids.filter((id) => fields.includes(hostConfigField(id))),
        ).toEqual(expected);
      }
    },
  );

  it("keeps default-off switches separate from measured denials", () => {
    const catalog = bundledHostCompatCatalog();
    const { subjects } = buildPresetCompareEntries(catalog);
    const results = (id: string) =>
      ids.map((key) =>
        hostConfigField(key).read(subjects[`preset:${id}`]!.config),
      );
    expect(results("claude")).toEqual([undefined, true, undefined]);
    expect(results("claude-desktop")).toEqual([undefined, true, false]);
    expect(results("claude-code-desktop")).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(results("chatgpt")).toEqual([undefined, undefined, false]);
    expect(catalog.hostsById["claude-code-desktop"]!.mcpProfile).toMatchObject({
      webmcp: false,
      apps: { appTools: { mcpApps: false, webmcp: false } },
    });
  });

  it("reads absent as not yet tested, not unsupported", () => {
    const config = subjects()["preset:claude"]!.config;
    for (const id of ids) {
      expect(getCaniuseSupportLevel(hostConfigField(id), config)).toBe(
        "untested",
      );
    }
    const off = subjects({ webmcp: false })["preset:claude"]!.config;
    expect(getCaniuseSupportLevel(hostConfigField("webmcp"), off)).not.toBe(
      "untested",
    );
  });
});

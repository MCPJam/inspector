import { describe, it, expect } from "vitest";
import {
  seedHostTemplate,
  HOST_TEMPLATES,
  DEFAULT_HOST_TEMPLATE_ID,
  DEFAULT_TEMPLATE_MODEL_ID,
  emptyHostConfigInputV2,
  type HostTemplateId,
} from "../src/host-config/templates/index.js";
import { XAA_MCP_EXTENSION } from "../src/xaa/mcp-init.js";
import { readXaaEnterprisePolicy } from "../src/xaa/enterprise-policy.js";
import { canonicalizeHostConfigV2 } from "../src/host-config/internal.js";
import { BUNDLED_HOST_COMPAT_CATALOG } from "../src/host-compat/catalog.generated.js";
import { getCatalogTemplate } from "../src/host-compat/catalog.js";

const ALL_IDS: HostTemplateId[] = [
  "mcpjam",
  "claude",
  "claude-desktop",
  "claude-code",
  "claude-code-desktop",
  "claude-code-web",
  "claude-ios",
  "claude-android",
  "chatgpt",
  "chatgpt-desktop",
  "chatgpt-ios",
  "chatgpt-android",
  "mistral",
  "goose",
  "slack",
  "cursor",
  "cursor-cli",
  "github-copilot",
  "copilot-cli",
  "codex",
  "codex-cli",
  "opencode",
  "copilot",
  "vscode",
  "agentcore",
  "n8n",
  "gemini",
  "perplexity",
  "cline",
  "notion",
  "muse",
  "grokbot",
];

describe("seedHostTemplate", () => {
  it.each(["claude-ios", "claude-android"] as const)(
    "keeps the %s template emulated",
    (id) => {
      const template = seedHostTemplate(id);
      expect(template.hostStyle).toBe(id);
      expect(template.harness).toBeUndefined();
    }
  );

  it.each([
    ["chatgpt-work", "chatgpt"],
    ["chatgpt-work-desktop", "chatgpt-desktop"],
  ])("rejects %s and recommends %s", (id, replacement) => {
    expect(() => seedHostTemplate(id as HostTemplateId)).toThrow(
      `Choose "${replacement}" instead.`
    );
  });

  it("exposes one HOST_TEMPLATES entry per id", () => {
    expect(HOST_TEMPLATES.map((t) => t.id).sort()).toEqual([...ALL_IDS].sort());
  });

  it("pins DEFAULT_TEMPLATE_MODEL_ID, a dotted hosted id, on the default template", () => {
    expect(seedHostTemplate(DEFAULT_HOST_TEMPLATE_ID).modelId).toBe(
      DEFAULT_TEMPLATE_MODEL_ID
    );
    expect(DEFAULT_TEMPLATE_MODEL_ID).toMatch(
      /^anthropic\/claude-[a-z]+-\d+\.\d+$/
    );
  });

  // Mid-session sign-in knobs are written ONLY where a host's published docs
  // differ from the absent value, and every other persona leaves all four
  // absent. Values come from docs, not a probe, so re-check them when a
  // manual measurement pass lands.
  // A template and the shipped host catalog describe the same host, so the
  // same "Claude" must start sign-in on the same 401 either way.
  it.each(["claude", "claude-desktop", "claude-code"] as const)(
    "seeds the %s sign-in trigger the bundled host catalog ships",
    (id) => {
      const catalogProfile = (
        BUNDLED_HOST_COMPAT_CATALOG.hostsById as Record<
          string,
          { mcpProfile?: { unauthorizedChallengeTrigger?: string } }
        >
      )[id]?.mcpProfile;
      expect(
        seedHostTemplate(id).mcpProfile?.unauthorizedChallengeTrigger
      ).toBe(catalogProfile?.unauthorizedChallengeTrigger);
    }
  );

  // Both follow Claude's embedded-sites doc, so a client seeded here loads a
  // view's declared frame origins exactly when a catalog-created one does.
  it.each(["claude", "claude-desktop"] as const)(
    "seeds the %s frame domains the bundled host catalog ships",
    (id) => {
      type Overrides = { cspFrameDomains?: boolean };
      const catalogOverrides = (
        BUNDLED_HOST_COMPAT_CATALOG.hostsById as Record<
          string,
          { mcpProfile?: { apps?: { mcpAppsOverrides?: Overrides } } }
        >
      )[id]?.mcpProfile?.apps?.mcpAppsOverrides;
      const seeded = seedHostTemplate(id).mcpProfile?.apps?.mcpAppsOverrides;
      expect(seeded?.cspFrameDomains).toBe(true);
      expect(seeded?.cspFrameDomains).toBe(catalogOverrides?.cspFrameDomains);
    }
  );

  it("seeds the documented sign-in knobs, and only on Claude, Claude Code and ChatGPT", () => {
    const KEYS = [
      "unauthorizedChallenge",
      "unauthorizedChallengeTrigger",
      "toolResultAuthChallenge",
      "toolResultAuthChallengeTrigger",
    ] as const;
    const expected: Partial<Record<HostTemplateId, Record<string, string>>> = {
      claude: { unauthorizedChallengeTrigger: "bearer-header" },
      "claude-desktop": { unauthorizedChallengeTrigger: "bearer-header" },
      "claude-code": {
        unauthorizedChallenge: "notify",
        unauthorizedChallengeTrigger: "bearer-header",
      },
      chatgpt: { toolResultAuthChallenge: "prompt" },
      // Claude Code's app clients connect through claude.ai's connector stack,
      // and the ChatGPT variants through ChatGPT's, so the same docs apply.
      "claude-code-desktop": { unauthorizedChallengeTrigger: "bearer-header" },
      "claude-code-web": { unauthorizedChallengeTrigger: "bearer-header" },
      "claude-ios": { unauthorizedChallengeTrigger: "bearer-header" },
      "claude-android": { unauthorizedChallengeTrigger: "bearer-header" },
      "chatgpt-desktop": { toolResultAuthChallenge: "prompt" },
      "chatgpt-ios": { toolResultAuthChallenge: "prompt" },
      "chatgpt-android": { toolResultAuthChallenge: "prompt" },
    };
    for (const id of ALL_IDS) {
      const seeded = seedHostTemplate(id);
      const written: Record<string, unknown> = {};
      for (const key of KEYS) {
        const value = seeded.mcpProfile?.[key];
        if (value !== undefined) written[key] = value;
      }
      expect({ id, written }).toEqual({ id, written: expected[id] ?? {} });
      // And the canonicalizer stores them as written.
      const canonical = canonicalizeHostConfigV2(seeded as never).mcpProfile as
        Record<string, unknown> | undefined;
      for (const [key, value] of Object.entries(written)) {
        expect(canonical?.[key]).toBe(value);
      }
    }
  });

  it("seeds a usable config for every template id and theme", () => {
    for (const id of ALL_IDS) {
      for (const theme of ["light", "dark"] as const) {
        const config = seedHostTemplate(id, { theme });
        expect(typeof config.hostStyle).toBe("string");
        expect(config.serverIds).toEqual([]);
        // clientCapabilities is always seeded (MCP UI extension etc.).
        expect(config.clientCapabilities).toBeTypeOf("object");
      }
    }
  });

  it("preserves documented discovery defaults in legacy and bundled catalog creation", () => {
    const autoHosts = new Set<HostTemplateId>([
      "claude",
      "claude-desktop",
      "claude-ios",
      "claude-android",
      "copilot-cli",
    ]);
    const onHosts = new Set<HostTemplateId>([
      "claude-code",
      "claude-code-desktop",
      "claude-code-web",
      "chatgpt",
      "chatgpt-desktop",
      "chatgpt-ios",
      "chatgpt-android",
      "codex-cli",
      "opencode",
      "cursor",
      "cursor-cli",
      "codex",
      "vscode",
      "goose",
      "grokbot",
      "notion",
    ]);

    for (const id of ALL_IDS) {
      const expected = autoHosts.has(id) ? undefined : onHosts.has(id);
      for (const config of [
        seedHostTemplate(id),
        getCatalogTemplate(BUNDLED_HOST_COMPAT_CATALOG, id),
      ]) {
        if (!config) throw new Error(`Missing host template: ${id}`);
        expect(config.progressiveToolDiscovery, id).toBe(expected);
        const serialized = JSON.parse(JSON.stringify(config));
        expect(serialized.progressiveToolDiscovery, id).toBe(expected);
        if (autoHosts.has(id)) {
          expect(serialized, id).not.toHaveProperty("progressiveToolDiscovery");
        }
      }
    }
  });

  // The SDK templates are hand-written copies of the backend rows; the bundled
  // catalog is generated from those rows. Comparing the two keeps them in
  // lockstep without relying on the golden snapshot.
  it.each(["chatgpt-ios", "chatgpt-android"] as const)(
    "keeps the %s template in lockstep with its bundled catalog row",
    (id) => {
      const seeded = seedHostTemplate(id);
      const bundled = getCatalogTemplate(BUNDLED_HOST_COMPAT_CATALOG, id);
      if (!bundled) throw new Error(`Missing catalog row: ${id}`);
      expect(seeded.mcpProfile?.apps).toEqual(bundled.mcpProfile?.apps);
      expect(seeded.hostContext?.containerDimensions).toEqual(
        bundled.hostContext?.containerDimensions
      );
    }
  );

  it("records each ChatGPT phone's own measured facts", () => {
    const ios = seedHostTemplate("chatgpt-ios").mcpProfile?.apps;
    const android = seedHostTemplate("chatgpt-android").mcpProfile?.apps;
    expect(
      seedHostTemplate("chatgpt-ios").hostContext?.containerDimensions
    ).toEqual({ maxWidth: 354 });
    expect(
      seedHostTemplate("chatgpt-android").hostContext?.containerDimensions
    ).toEqual({ maxWidth: 371 });
    expect(ios?.sandbox?.permissions?.allow).toEqual({ microphone: true });
    expect(android?.sandbox?.permissions?.allow).toEqual({
      clipboardWrite: true,
    });
    expect(ios?.mcpAppsOverrides).not.toHaveProperty("hostContextChanged");
    expect(android?.mcpAppsOverrides?.hostContextChanged).toBe(true);
    expect(ios?.mcpAppsOverrides?.cspConnectDomains).toEqual({
      fetch: true,
      xhr: true,
    });
    expect(android?.mcpAppsOverrides?.cspConnectDomains).toEqual({
      fetch: true,
      xhr: true,
      websocket: true,
    });
    for (const apps of [ios, android]) {
      expect(apps?.compatRuntime?.openaiAppsOverrides).toEqual({
        selectFiles: false,
        setOpenInAppUrl: false,
        notifyIntrinsicHeight: false,
      });
    }
  });

  // The MCPJam persona is the inspector's own client and supports the full
  // XAA path, so it declares the enterprise-managed-authorization extension.
  // Every real-host persona must NOT — a seed refactor that leaks the key
  // into inheriting templates (claude/chatgpt/cursor/copilot/vscode all
  // derive their clientCapabilities from the empty-input base) fails here.
  it("advertises EMA on the mcpjam template and on no other", () => {
    for (const id of ALL_IDS) {
      const config = seedHostTemplate(id, { theme: "dark" });
      const exts = (config.clientCapabilities as { extensions?: unknown })
        ?.extensions;
      const hasEma =
        typeof exts === "object" &&
        exts !== null &&
        Object.prototype.hasOwnProperty.call(exts, XAA_MCP_EXTENSION);
      expect(hasEma, `template ${id}`).toBe(id === "mcpjam");
    }
    // The MCP UI default rides along untouched on the mcpjam seed.
    const mcpjam = seedHostTemplate("mcpjam", { theme: "dark" });
    const mcpjamExts = (
      mcpjam.clientCapabilities as { extensions: Record<string, unknown> }
    ).extensions;
    expect(mcpjamExts["io.modelcontextprotocol/ui"]).toBeDefined();
    expect(mcpjamExts[XAA_MCP_EXTENSION]).toEqual({});
  });

  // The enterprise-managed POLICY (com.mcpjam/enterprise-managed-auth under
  // mcpProfile.extensions) is opt-in per host — OFF for EVERY persona,
  // mcpjam included (product decision 2026-07-14). Unlike the EMA
  // *capability* above (mcpjam alone advertises support), no seed may carry
  // the policy; this guards against a future seed change enabling
  // enforcement-by-default.
  it("seeds the enterprise-managed policy on NO persona", () => {
    for (const id of ALL_IDS) {
      const state = readXaaEnterprisePolicy(seedHostTemplate(id).mcpProfile);
      expect(state.kind, `template ${id}`).toBe("off");
    }
  });

  it("matches the documented model + style for the claude template", () => {
    const config = seedHostTemplate("claude", { theme: "dark" });
    expect(config.hostStyle).toBe("claude");
    expect(config.modelId).toBe("anthropic/claude-haiku-5.5");
  });

  it("keeps Claude protocol and app capabilities faithful to the probe, with frameDomains from Claude's docs", () => {
    const config = seedHostTemplate("claude", { theme: "dark" });
    const profile = config.mcpProfile;

    expect(profile).toMatchObject({
      mcpProtocolVersion: "auto",
      mrtrModes: { requestState: false, elicitation: false },
      initialize: {
        supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
        clientInfo: { name: "claude-ai", version: "0.1.0" },
      },
    });
    expect(profile?.apps?.mcpAppsOverrides).toMatchObject({
      availableDisplayModes: ["inline", "fullscreen"],
      cspConnectDomains: { fetch: true, xhr: true, websocket: true },
      cspResourceDomains: {
        script: true,
        stylesheet: true,
        image: true,
        font: true,
        media: true,
      },
      cspFrameDomains: true,
      cspBaseUriDomains: false,
      requestTeardown: false,
      resourceCacheTtl: true,
    });
    expect(profile).not.toHaveProperty("toolCallCancellation");
    expect(profile?.apps?.mcpAppsOverrides).not.toHaveProperty("toolCancelled");
  });

  it("seeds the real Claude Code harness + a personal computer", () => {
    const config = seedHostTemplate("claude-code", { theme: "dark" });
    expect(config.hostStyle).toBe("claude-code");
    expect(config.modelId).toBe("anthropic/claude-haiku-5.5");
    expect(config.harness).toBe("claude-code");
    expect(config.computer).toEqual({ kind: "personal" });
    // New clients ask before a tool runs.
    expect(config.requireToolApproval).toBe(true);
    expect(config.progressiveToolDiscovery).toBe(true);
    // The pinned runtime's version, not the newer CLI the catalog probed.
    expect(config.mcpProfile?.initialize?.clientInfo?.version).toBe("2.1.290");
  });

  it("starts new clients from each harness CLI template with tool approval on", () => {
    for (const id of [
      "claude-code",
      "codex-cli",
      "copilot-cli",
      "cursor-cli",
      "opencode",
    ] as const) {
      expect(seedHostTemplate(id).requireToolApproval, id).toBe(true);
    }
  });

  it("seeds the real Codex harness + a personal computer", () => {
    const config = seedHostTemplate("codex", { theme: "dark" });
    expect(config.hostStyle).toBe("codex");
    expect(config.harness).toBe("codex");
    expect(config.computer).toEqual({ kind: "personal" });
    // Codex (like Claude Code) can't pause for interactive approval.
    expect(config.requireToolApproval).toBe(false);
    expect(config.clientCapabilities).toMatchObject({
      extensions: {
        "io.modelcontextprotocol/ui": {
          mimeTypes: ["text/html;profile=mcp-app", "text/html+skybridge"],
        },
      },
    });
    expect(config.mcpProfile?.apps?.mcpAppsOverrides).toMatchObject({
      cspConnectDomains: { fetch: true, xhr: true, websocket: true },
    });
    const effective = canonicalizeHostConfigV2(config);
    expect(effective.mcpProfile?.apps?.mcpAppsOverrides).toMatchObject({
      cspConnectDomains: { fetch: true, xhr: true, websocket: true },
    });
  });

  // The CLI's measured handshake, which native admission counts as no gap,
  // and the settings it checks at the values that add none. The seed and the
  // bundled catalog row it falls back to carry the same values.
  it("seeds Cursor CLI with the bundled catalog's measured handshake", () => {
    const passThroughFields = (config: {
      respectToolVisibility?: boolean;
      connectionDefaults: { requestTimeout: number };
      clientCapabilities: Record<string, unknown>;
      mcpProfile?: {
        profileVersion?: number;
        initialize?: unknown;
        versionNegotiation?: unknown;
      };
    }) => ({
      respectToolVisibility: config.respectToolVisibility,
      requestTimeout: config.connectionDefaults.requestTimeout,
      clientCapabilities: config.clientCapabilities,
      initialize: config.mcpProfile?.initialize,
      versionNegotiation: config.mcpProfile?.versionNegotiation,
    });
    const seeded = seedHostTemplate("cursor-cli", { theme: "dark" });
    expect(passThroughFields(seeded)).toEqual({
      respectToolVisibility: false,
      requestTimeout: 300_000,
      clientCapabilities: { elicitation: { form: {} } },
      initialize: { clientInfo: { name: "Cursor", version: "1.0.0" } },
      // The CLI's own negotiation, which native admission counts as no pin.
      versionNegotiation: "legacy-first",
    });
    expect(
      passThroughFields(BUNDLED_HOST_COMPAT_CATALOG.hostsById["cursor-cli"])
    ).toEqual(passThroughFields(seeded));
    expect(BUNDLED_HOST_COMPAT_CATALOG.hostsById["cursor-cli"]).toMatchObject({
      provenance: "probe",
      supportedProtocolVersions: ["2025-11-25", "2026-07-28"],
    });
    expect(canonicalizeHostConfigV2(seeded).mcpProfile).toEqual({
      profileVersion: 1,
      versionNegotiation: "legacy-first",
      initialize: { clientInfo: { name: "Cursor", version: "1.0.0" } },
    });
  });

  it("threads appVersion into the mcpjam template (and only it)", () => {
    const mcpjam = seedHostTemplate("mcpjam", { appVersion: "9.9.9" });
    const profile = mcpjam.mcpProfile as Record<string, any>;
    expect(mcpjam.modelId).toBe("anthropic/claude-haiku-5.5");
    expect(profile.initialize.clientInfo.version).toBe("9.9.9");
    expect(profile.apps.uiInitialize.hostInfo.version).toBe("9.9.9");

    // The claude template pins a literal version — appVersion must not leak in.
    const claude = seedHostTemplate("claude", { appVersion: "9.9.9" });
    const claudeProfile = claude.mcpProfile as Record<string, any>;
    expect(claudeProfile.apps.uiInitialize.hostInfo.version).toBe("1.0.0");
  });

  it("reflects theme in the seeded hostContext styles", () => {
    const light = seedHostTemplate("mcpjam", { theme: "light" });
    const dark = seedHostTemplate("mcpjam", { theme: "dark" });
    expect((light.hostContext as any).theme).toBe("light");
    expect((dark.hostContext as any).theme).toBe("dark");
    expect(light.hostContext).not.toEqual(dark.hostContext);
  });

  it("keeps the Copilot Desktop preset aligned with the backend after saving", () => {
    const seeded = seedHostTemplate("github-copilot");
    const bundled = BUNDLED_HOST_COMPAT_CATALOG.hostsById["github-copilot"];
    const saved = canonicalizeHostConfigV2(seeded);
    expect(saved.clientCapabilities).toEqual(bundled.clientCapabilities);
    expect(saved.mcpProfile).toMatchObject(bundled.mcpProfile);
    expect(saved.hostContext).toEqual(bundled.hostContext);
    expect(saved.clientCapabilities).toMatchObject({
      extensions: { "io.modelcontextprotocol/tasks": {} },
    });
    const { fonts } = bundled.hostContext.styles.css;
    expect(fonts.match(/@font-face/g)).toHaveLength(10);
    expect(fonts).not.toContain("localhost");
  });

  it("keeps Goose HostContext style variables faithful to the raw probe", () => {
    const config = seedHostTemplate("goose", { theme: "dark" });
    const variables = (config.hostContext as any).styles.variables;

    expect(variables["--color-text-primary"]).toBe(
      "light-dark(#3f434b, #ffffff)"
    );
    expect(variables["--color-background-primary"]).toBe(
      "light-dark(#ffffff, #22252a)"
    );
  });

  it("keeps desktop-only mentions and files off in the ChatGPT Web seed and bundled catalog", () => {
    const seeded =
      seedHostTemplate("chatgpt").mcpProfile?.apps?.pluginExtensions;
    const bundled =
      BUNDLED_HOST_COMPAT_CATALOG.hostsById.chatgpt.mcpProfile.apps
        .pluginExtensions;
    for (const extensions of [seeded, bundled]) {
      expect(extensions).toMatchObject({
        enabled: true,
        capabilities: {
          mentions: false,
          fileResources: false,
          fileViewers: false,
          localFiles: false,
        },
      });
    }
  });

  it.each(["codex", "chatgpt", "chatgpt-desktop"] as const)(
    "matches the %s catalog handshake and widget host",
    (id) => {
      const seed = seedHostTemplate(id);
      const host = BUNDLED_HOST_COMPAT_CATALOG.hostsById[id];
      expect(seed.clientCapabilities).toEqual(host.clientCapabilities);
      expect(seed.mcpProfile?.initialize?.clientInfo).toEqual(
        host.mcpProfile.initialize.clientInfo
      );
      expect(seed.mcpProfile?.apps?.uiInitialize).toEqual(
        host.mcpProfile.apps.uiInitialize
      );
    }
  );

  it.each([
    "claude",
    "claude-desktop",
    "claude-code-desktop",
    "chatgpt",
  ] as const)(
    "keeps the %s resource and widget probes in sync with the catalog",
    (id) => {
      const seed = seedHostTemplate(id, { theme: "dark" });
      const catalog = BUNDLED_HOST_COMPAT_CATALOG.hostsById[id];
      expect(seed.hostContext.styles).toEqual(catalog.hostContext.styles);
      const profile = canonicalizeHostConfigV2(seed).mcpProfile;
      expect(profile?.modelResources).toEqual(
        catalog.mcpProfile.modelResources
      );
      expect(profile?.apps?.appTools).toEqual(
        "appTools" in catalog.mcpProfile.apps
          ? catalog.mcpProfile.apps.appTools
          : undefined
      );
      expect(profile?.apps?.blockModelOnlyCalls).toBe(
        catalog.mcpProfile.apps.blockModelOnlyCalls
      );
      for (const key of [
        "serverResourcesList",
        "contextDelivery",
        "downloadFile",
        "sandboxPermissions",
        "widgetDisplayModeRequests",
      ] as const) {
        expect(profile?.apps?.mcpAppsOverrides?.[key]).toBe(
          catalog.mcpProfile.apps.mcpAppsOverrides[key]
        );
      }
      expect(seed.hostContext.safeAreaInsets).toEqual(
        catalog.hostContext.safeAreaInsets
      );
    }
  );

  it("keeps ChatGPT raw host capabilities faithful to the probe", () => {
    const config = seedHostTemplate("chatgpt", { theme: "dark" });

    expect(config.hostCapabilitiesOverride).toMatchObject({
      serverResources: {},
      logging: {},
    });
    expect(config.hostCapabilitiesOverride).toHaveProperty("downloadFile");
    expect(config.mcpProfile?.mcpProtocolVersion).toBe("auto");
    expect(config.mcpProfile?.initialize?.supportedProtocolVersions).toEqual([
      "2025-03-26",
      "2025-06-18",
      "2025-11-25",
    ]);
    // `connect-src` is one directive, so its subtypes cannot diverge: the
    // declared wss endpoint connected while an undeclared one took a real
    // violation, so the declared list is honored for fetch and XHR too.
    expect(config.mcpProfile?.apps?.mcpAppsOverrides).toMatchObject({
      cspFrameDomains: true,
      cspBaseUriDomains: true,
      cspConnectDomains: { fetch: true, xhr: true, websocket: true },
    });
    const effective = canonicalizeHostConfigV2(config);
    expect(effective.mcpProfile?.apps?.mcpAppsOverrides).toMatchObject({
      cspConnectDomains: { fetch: true, xhr: true, websocket: true },
    });
    expect(config.mcpProfile?.apps?.mcpAppsOverrides).toMatchObject({
      cspResourceDomains: {
        script: true,
        stylesheet: true,
        image: true,
        font: true,
        media: true,
      },
    });
    expect(config.mcpProfile?.apps?.sandbox?.csp?.cspDirectives).toEqual({
      "base-uri": ["'none'"],
      "frame-src": ["'self'", "data:", "blob:"],
    });
  });

  it("allows esm.sh only on hosts whose sandbox loaded it undeclared", () => {
    const cspDirectivesOf = (id: HostTemplateId) =>
      seedHostTemplate(id, { theme: "dark" }).mcpProfile?.apps?.sandbox?.csp
        ?.cspDirectives ?? {};
    // ChatGPT and Codex block esm.sh undeclared, with the other CDN canaries,
    // so neither keeps any connect or resource baseline.
    for (const id of ["chatgpt", "codex"] as const) {
      const directives = cspDirectivesOf(id);
      for (const directive of [
        "connect-src",
        "script-src",
        "style-src",
        "img-src",
        "font-src",
        "media-src",
      ]) {
        expect(directives[directive], `${id} ${directive}`).toBeUndefined();
      }
    }
    // Claude's CSP blocked it everywhere, so no directive may list it.
    for (const id of ["claude", "claude-desktop"] as const) {
      const directives = cspDirectivesOf(id);
      expect(Object.keys(directives).length).toBeGreaterThan(0);
      for (const [directive, sources] of Object.entries(directives)) {
        expect(sources, `${id} ${directive}`).not.toContain("https://esm.sh");
      }
    }
  });

  it("keeps Cursor CSP subtype findings in the SDK seed", () => {
    const config = seedHostTemplate("cursor", { theme: "dark" });
    expect(config.mcpProfile?.apps?.uiInitialize?.hostInfo.version).toBe(
      "3.32.24"
    );
    expect(config.mcpProfile?.apps?.mcpAppsOverrides).toMatchObject({
      cspConnectDomains: { fetch: true, xhr: true, websocket: true },
      cspResourceDomains: {
        script: true,
        stylesheet: true,
        image: true,
        font: true,
        media: true,
      },
    });
  });

  it("labels and persists the Copilot documented runtime surface", () => {
    const config = seedHostTemplate("copilot", { theme: "dark" });
    const profile = config.mcpProfile;

    // 2026-10-12 probe: `server/discover` at 2026-07-28 as `Sydney` 1.0.0,
    // and a real ui/initialize reporting `M365Copilot` 1.0.0.
    expect(profile?.mcpProtocolVersion).toBe("auto");
    expect(profile?.initialize?.clientInfo).toEqual({
      name: "Sydney",
      version: "1.0.0",
    });
    expect(profile?.apps?.uiInitialize?.hostInfo).toEqual({
      name: "M365Copilot",
      version: "1.0.0",
    });
    expect(profile?.apps?.sandbox?.permissions).toEqual({
      mode: "custom",
      allow: { clipboardWrite: true },
    });
    expect(profile?.apps?.compatRuntime).toMatchObject({
      openaiApps: true,
      openaiAppsOverrides: {
        callTool: true,
        sendFollowUpMessage: true,
        requestDisplayMode: "fullscreen-only",
        uploadFile: false,
        getFileDownloadUrl: false,
        requestModal: false,
      },
    });
    expect(config.hostCapabilitiesOverride).toEqual({
      openLinks: {},
      serverTools: {},
      serverResources: {},
      logging: {},
      downloadFile: {},
      message: { text: {} },
      updateModelContext: { text: {} },
    });
  });

  it("keeps Goose host capabilities faithful to the raw probe", () => {
    const config = seedHostTemplate("goose", { theme: "dark" });
    const apps = config.mcpProfile?.apps;

    // serverResources and logging were advertised.
    expect(config.hostCapabilitiesOverride).toEqual({
      openLinks: {},
      serverTools: {},
      serverResources: {},
      logging: {},
      message: { text: {} },
    });
    expect(apps?.sandbox?.sameOriginAppIframe).toBe(true);
    expect(apps?.mcpAppsOverrides).toMatchObject({
      openLinks: true,
      serverTools: true,
      hostContextChanged: true,
      toolResult: {
        structuredContent: true,
        content: {
          text: true,
          image: true,
          audio: true,
          resource: true,
          resourceLink: true,
        },
      },
      serverResources: true,
      serverResourcesList: false,
      logging: true,
      updateModelContext: false,
      message: true,
      messageContent: {
        text: true,
        image: false,
        audio: false,
        resource: false,
        resourceLink: false,
      },
      sandboxPermissions: false,
      // All ten loaded only once declared in paired run AJMB-SK5W.
      cspFrameDomains: true,
      cspBaseUriDomains: true,
      cspConnectDomains: { fetch: true, xhr: true, websocket: true },
      cspResourceDomains: {
        script: true,
        stylesheet: true,
        image: true,
        font: true,
        media: true,
      },
      resourcePrefersBorder: true,
      downloadFile: false,
      requestTeardown: false,
    });
  });

  it("keeps Slack HostContext and capabilities faithful to the raw probe", () => {
    const config = seedHostTemplate("slack", { theme: "dark" });
    const apps = config.mcpProfile?.apps as any;

    expect(config.clientCapabilities).toEqual({
      extensions: {
        "io.slack/block-kit": {
          mimeTypes: ["application/vnd.slack.blocks+json"],
        },
        "io.modelcontextprotocol/ui": {
          mimeTypes: ["text/html;profile=mcp-app"],
        },
      },
    });
    expect(config.hostCapabilitiesOverride).toEqual({
      openLinks: {},
      serverTools: {},
      serverResources: {},
      logging: {},
      message: { text: {} },
    });
    expect((config.hostContext as any).theme).toBe("dark");
    expect((config.hostContext as any).containerDimensions).toEqual({
      maxWidth: 598,
    });
    expect((config.hostContext as any).styles.variables["--font-sans"]).toBe(
      '"Slack-Lato", "Slack-Fractions", "appleLogo", sans-serif'
    );
    expect(
      (config.hostContext as any).styles.variables["--color-background-primary"]
    ).toBe("#1a1d21");
    expect(
      (config.hostContext as any).styles.variables["--color-text-primary"]
    ).toBe("#f8f8f8");
    expect(apps?.uiInitialize?.hostInfo).toEqual({
      name: "Slackbot",
      version: "1.0.0",
    });
    expect(apps?.compatRuntime).toEqual({ openaiApps: false });
    expect(apps?.mcpAppsOverrides).toMatchObject({
      availableDisplayModes: ["inline", "fullscreen"],
      toolInputPartial: false,
      toolInfo: true,
      openLinks: true,
      serverTools: true,
      serverResources: true,
      logging: true,
      updateModelContext: false,
      message: true,
      sandboxPermissions: false,
    });
  });

  it("keeps VS Code handshake facts and deliberate emulator defaults", () => {
    const config = seedHostTemplate("vscode", { theme: "dark" });
    const profile = config.mcpProfile;
    const hostContext = config.hostContext as {
      styles: { variables: Record<string, string> };
    };

    expect(config.clientCapabilities).toMatchObject({
      roots: { listChanged: true },
      sampling: {},
      elicitation: { form: {}, url: {} },
      tasks: {
        list: {},
        cancel: {},
        requests: {
          sampling: { createMessage: {} },
          elicitation: { create: {} },
        },
      },
    });
    expect(config.hostCapabilitiesOverride).toMatchObject({
      serverTools: { listChanged: true },
      serverResources: { listChanged: true },
      updateModelContext: {
        audio: {},
        image: {},
        resourceLink: {},
        resource: {},
        structuredContent: {},
      },
      downloadFile: {},
    });
    expect(config.hostContext).toMatchObject({
      theme: "dark",
      availableDisplayModes: ["inline", "fullscreen"],
      containerDimensions: { width: 494, maxHeight: 720 },
      locale: "en-us",
      deviceCapabilities: { touch: false, hover: true },
    });
    expect(hostContext.styles.variables["--font-text-md-size"]).toBe("13px");
    expect(hostContext.styles.variables["--color-background-primary"]).toBe(
      "#1e1e1e"
    );
    const lightConfig = seedHostTemplate("vscode", { theme: "light" });
    expect(
      (lightConfig.hostContext as typeof hostContext).styles.variables[
        "--color-background-primary"
      ]
    ).toBe("#ffffff");
    expect(profile?.initialize).toEqual({
      // Widened beyond the single version VS Code negotiates by default: it
      // accepts all three 2025 revisions.
      supportedProtocolVersions: ["2025-03-26", "2025-06-18", "2025-11-25"],
      clientInfo: { name: "Visual Studio Code", version: "1.136.1" },
    });
    // 2026-10-26 capture. `initialize.clientInfo` above stays on 1.136.1:
    // that run's wire clientInfo was `copilot-cli`, so it cannot speak for
    // what VS Code's own MCP client sends.
    expect(profile?.apps?.uiInitialize?.hostInfo).toEqual({
      name: "Visual Studio Code",
      version: "1.148.0",
    });
    expect(profile?.apps?.compatRuntime).toEqual({ openaiApps: false });
    expect(profile?.apps?.mcpAppsOverrides).toMatchObject({
      availableDisplayModes: ["inline", "fullscreen"],
      toolInputPartial: true,
      toolCancelled: true,
      hostContextChanged: true,
      resourceTeardown: true,
      toolInfo: false,
      updateModelContext: true,
      message: false,
      cspFrameDomains: true,
      cspBaseUriDomains: true,
      resourcePrefersBorder: true,
      requestTeardown: true,
      widgetDisplayModeRequests: "accept",
    });
    expect(profile?.apps?.sandbox?.sandboxAttrs).toEqual([
      "allow-pointer-lock",
      "allow-downloads",
      "allow-forms",
    ]);
    expect(profile?.apps?.sandbox?.csp).toEqual({ mode: "declared" });
  });

  it("emptyHostConfigInputV2 deep-clones inputs (no aliasing)", () => {
    const caps = { extensions: { foo: { bar: 1 } } };
    const config = emptyHostConfigInputV2({ clientCapabilities: caps });
    (config.clientCapabilities as any).extensions.foo.bar = 999;
    expect(caps.extensions.foo.bar).toBe(1);
  });

  it("emptyHostConfigInputV2 leaves skillSelection absent by default and clones it when seeded", () => {
    // Absent stays absent — a fresh seed must hash byte-identically to a
    // pre-feature seed (the canonicalizer omits an absent skillSelection).
    const fresh = emptyHostConfigInputV2();
    expect("skillSelection" in fresh).toBe(false);

    const skillSelection = {
      mode: "explicit" as const,
      skillIds: ["sk-1"],
    };
    const seeded = emptyHostConfigInputV2({ skillSelection });
    expect(seeded.skillSelection).toEqual({
      mode: "explicit",
      skillIds: ["sk-1"],
    });
    // Cloned, not aliased.
    skillSelection.skillIds.push("sk-2");
    expect(seeded.skillSelection).toEqual({
      mode: "explicit",
      skillIds: ["sk-1"],
    });
  });

  // Golden-output guard. The committed snapshot was captured when these seeds
  // were extracted from the old inspector client template adapter. It now locks
  // the fallback seed output so any accidental drift — a changed default, a
  // dropped field — fails CI and must be re-blessed deliberately. `appVersion`
  // is pinned so the snapshot is deterministic.
  it("reports a Codex desktop build new enough for Apps that gate on OpenAI's documented minimum", () => {
    const version = (
      seedHostTemplate("codex", { appVersion: "0.0.0-test" }).mcpProfile?.apps
        ?.uiInitialize?.hostInfo as { version?: string } | undefined
    )?.version;
    expect(
      version?.localeCompare("26.928.20710", undefined, { numeric: true })
    ).toBeGreaterThanOrEqual(0);
  });

  it("seed output matches the committed golden snapshot", () => {
    const golden: Record<string, unknown> = {};
    for (const id of ALL_IDS) {
      for (const theme of ["light", "dark"] as const) {
        golden[`${id}/${theme}`] = seedHostTemplate(id, {
          theme,
          appVersion: "0.0.0-test",
        });
      }
    }
    expect(golden).toMatchSnapshot();
  });
});

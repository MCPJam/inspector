import { describe, expect, it, vi } from "vitest";
import { seedHostTemplate } from "@mcpjam/sdk/host-config/templates";
import { UIType } from "@/lib/mcp-ui/mcp-apps-utils";
import {
  CHATGPT_HOST_STYLE,
  CLAUDE_HOST_STYLE,
  CLAUDE_CODE_HOST_STYLE,
  CODEX_HOST_STYLE,
  COPILOT_HOST_STYLE,
  DEFAULT_HOST_STYLE,
  GOOSE_HOST_STYLE,
  MCPJAM_HOST_STYLE,
  N8N_HOST_STYLE,
  NOTION_HOST_STYLE,
  OPENAI_APPS_FULL_SURFACE,
  PERPLEXITY_HOST_STYLE,
  SLACK_HOST_STYLE,
  SPEC_DEFAULT_HOST_CAPABILITIES,
  VSCODE_HOST_STYLE,
  findHostStyle,
  getCompatRuntimeForStyle,
  getHostCapabilitiesForStyle,
  getHostStyleOrDefault,
  isKnownHostStyleId,
  listHostStyles,
  listSelectableHostStyles,
  registerHostStyle,
  type HostStyleDefinition,
} from "..";

describe("host-styles registry", () => {
  it.each(["chatgpt-work", "chatgpt-work-desktop"])(
    "only shows %s when it is the saved style",
    (id) => {
      expect(listSelectableHostStyles().map((style) => style.id)).not.toContain(id);
      expect(listSelectableHostStyles(id).map((style) => style.id)).toContain(id);
    },
  );

  it("registers built-in host styles by id", () => {
    expect(findHostStyle("mcpjam")).toBe(MCPJAM_HOST_STYLE);
    expect(findHostStyle("claude")).toBe(CLAUDE_HOST_STYLE);
    expect(findHostStyle("chatgpt")).toBe(CHATGPT_HOST_STYLE);
    expect(findHostStyle("goose")).toBe(GOOSE_HOST_STYLE);
    expect(findHostStyle("slack")).toBe(SLACK_HOST_STYLE);
    expect(findHostStyle("copilot")).toBe(COPILOT_HOST_STYLE);
    expect(findHostStyle("codex")).toBe(CODEX_HOST_STYLE);
    expect(findHostStyle("claude-code")).toBe(CLAUDE_CODE_HOST_STYLE);
    expect(findHostStyle("n8n")).toBe(N8N_HOST_STYLE);
    expect(findHostStyle("perplexity")).toBe(PERPLEXITY_HOST_STYLE);
    expect(findHostStyle("notion")).toBe(NOTION_HOST_STYLE);
    expect(findHostStyle("vscode")).toBe(VSCODE_HOST_STYLE);
  });

  it("keeps the Microsoft 365 widget runtime scoped to its host", () => {
    const cli = findHostStyle("copilot-cli");
    expect(cli?.mcp.protocolOverride).toBe(UIType.MCP_APPS);
    expect(cli?.mcp.compatRuntime?.openaiApps).toBeUndefined();
    expect(COPILOT_HOST_STYLE.mcp.compatRuntime?.openaiApps).toBe(true);
  });

  it("registers GitHub Copilot Desktop apart from the CLI and Microsoft 365", () => {
    const desktop = findHostStyle("github-copilot");
    expect(desktop?.chatUi.label).toBe("GitHub Copilot Desktop");
    expect(desktop?.mcp.platform).toBe("desktop");
    expect(desktop?.mcp.protocolOverride).toBe(UIType.MCP_APPS);
    expect(desktop?.mcp.compatRuntime?.openaiApps).toBeUndefined();
    expect(desktop).not.toBe(findHostStyle("copilot-cli"));
    expect(desktop).not.toBe(COPILOT_HOST_STYLE);
    expect(
      desktop?.mcp.resolveStyleVariables("dark"),
    ).toHaveProperty("--color-background-primary");
  });

  it("returns undefined for unknown ids", () => {
    expect(findHostStyle("does-not-exist")).toBeUndefined();
    expect(findHostStyle(null)).toBeUndefined();
    expect(findHostStyle(undefined)).toBeUndefined();
  });

  it("falls back to mcpjam when an id is unknown or absent", () => {
    expect(DEFAULT_HOST_STYLE).toBe(MCPJAM_HOST_STYLE);
    expect(getHostStyleOrDefault(null)).toBe(MCPJAM_HOST_STYLE);
    expect(getHostStyleOrDefault("missing")).toBe(MCPJAM_HOST_STYLE);
    expect(getHostStyleOrDefault("chatgpt")).toBe(CHATGPT_HOST_STYLE);
  });

  it("recognises only registered ids via the type guard", () => {
    expect(isKnownHostStyleId("mcpjam")).toBe(true);
    expect(isKnownHostStyleId("claude")).toBe(true);
    expect(isKnownHostStyleId("chatgpt")).toBe(true);
    expect(isKnownHostStyleId("goose")).toBe(true);
    expect(isKnownHostStyleId("slack")).toBe(true);
    expect(isKnownHostStyleId("copilot")).toBe(true);
    expect(isKnownHostStyleId("codex")).toBe(true);
    expect(isKnownHostStyleId("claude-code")).toBe(true);
    expect(isKnownHostStyleId("n8n")).toBe(true);
    expect(isKnownHostStyleId("perplexity")).toBe(true);
    expect(isKnownHostStyleId("notion")).toBe(true);
    expect(isKnownHostStyleId("vscode")).toBe(true);
    expect(isKnownHostStyleId("unknown")).toBe(false);
    expect(isKnownHostStyleId(42)).toBe(false);
    expect(isKnownHostStyleId(null)).toBe(false);
  });

  it("includes the built-ins in listHostStyles in registration order", () => {
    const ids = listHostStyles().map((host) => host.id);
    expect(ids).toContain("mcpjam");
    expect(ids).toContain("claude");
    expect(ids).toContain("chatgpt");
    expect(ids).toContain("goose");
    expect(ids).toContain("slack");
    expect(ids).toContain("copilot");
    expect(ids).toContain("codex");
    expect(ids).toContain("claude-code");
    expect(ids).toContain("n8n");
    expect(ids).toContain("perplexity");
    expect(ids).toContain("notion");
    // MCPJam ships first so the default-fallback host appears at the top
    // of pickers.
    expect(ids.indexOf("mcpjam")).toBeLessThan(ids.indexOf("claude"));
    expect(ids.indexOf("claude")).toBeLessThan(ids.indexOf("chatgpt"));
    expect(ids.indexOf("mistral")).toBeLessThan(ids.indexOf("goose"));
    expect(ids.indexOf("goose")).toBeLessThan(ids.indexOf("slack"));
    expect(ids.indexOf("slack")).toBeLessThan(ids.indexOf("cursor"));
    // Copilot ships after Cursor (registration order in BUILT_IN_HOST_STYLES).
    expect(ids.indexOf("chatgpt")).toBeLessThan(ids.indexOf("copilot"));
    expect(ids.indexOf("copilot")).toBeLessThan(ids.indexOf("codex"));
    // Later headless/runtime presets ship after the core chat-style hosts.
    expect(ids.indexOf("codex")).toBeLessThan(ids.indexOf("claude-code"));
    expect(ids.indexOf("agentcore")).toBeLessThan(ids.indexOf("n8n"));
    expect(ids.indexOf("n8n")).toBeLessThan(ids.indexOf("perplexity"));
    expect(ids.indexOf("perplexity")).toBeLessThan(ids.indexOf("notion"));
  });

  it("registers custom host styles for project-defined hosts", () => {
    const fakeStyle: HostStyleDefinition = {
      id: "test-host-registry",
      mcp: {
        protocolOverride: CLAUDE_HOST_STYLE.mcp.protocolOverride,
        platform: "web",
        fontCss: "",
        mcpAppsCapabilities: CLAUDE_HOST_STYLE.mcp.mcpAppsCapabilities,
        resolveStyleVariables: CLAUDE_HOST_STYLE.mcp.resolveStyleVariables,
      },
      chatUi: {
        label: "Test Host",
        shortLabel: "Test-style host",
        pickerDescription: "Test chrome",
        logoSrc: "/test-logo.png",
        family: "claude",
        resolveChatBackground: () => "rgba(0, 0, 0, 1)",
        loadingIndicator: CLAUDE_HOST_STYLE.chatUi.loadingIndicator,
      },
    };

    registerHostStyle(fakeStyle);

    expect(findHostStyle("test-host-registry")).toBe(fakeStyle);
    expect(isKnownHostStyleId("test-host-registry")).toBe(true);
    expect(listHostStyles()).toContain(fakeStyle);
  });

  it("derives the host style's hostCapabilities blob from the matrix preset by id", () => {
    // Identity equality no longer holds — buildHostCapabilities returns a
    // fresh object each call. Verify the derived blob's shape instead.
    expect(getHostCapabilitiesForStyle("claude")).toEqual({
      openLinks: {},
      serverTools: {},
      serverResources: {},
      logging: {},
      updateModelContext: { text: {} },
      message: { text: {} },
      downloadFile: {},
    });
    // ChatGPT keeps serverResources / logging and advertises downloadFile.
    // Model context and messages advertise every content type in OpenAI's
    // Supported Content table, not just text.
    expect(getHostCapabilitiesForStyle("chatgpt")).toEqual({
      openLinks: {},
      serverTools: {},
      serverResources: {},
      logging: {},
      updateModelContext: {
        text: {},
        image: {},
        resourceLink: {},
        resource: {},
        structuredContent: {},
      },
      message: { text: {}, image: {}, resourceLink: {}, resource: {} },
      downloadFile: {},
    });
  });

  it("gives Codex the same OpenAI App content types as ChatGPT", () => {
    const codex = getHostCapabilitiesForStyle("codex");
    const chatgpt = getHostCapabilitiesForStyle("chatgpt");
    expect(codex.updateModelContext).toEqual(chatgpt.updateModelContext);
    expect(codex.message).toEqual(chatgpt.message);
  });

  it("keeps the text-only default for other ChatGPT-family styles", () => {
    expect(getHostCapabilitiesForStyle("copilot").message).toEqual({
      text: {},
    });
    expect(getHostCapabilitiesForStyle("mistral").updateModelContext).toEqual(
      getHostCapabilitiesForStyle("claude").updateModelContext
    );
  });

  it("falls back to the spec-default capabilities for unknown ids (NOT claude)", () => {
    // Critical: we don't want unknown ids to silently impersonate Claude's
    // capability blob. The honest fallback is "no claims."
    expect(getHostCapabilitiesForStyle("does-not-exist")).toBe(
      SPEC_DEFAULT_HOST_CAPABILITIES
    );
    expect(getHostCapabilitiesForStyle(null)).toBe(
      SPEC_DEFAULT_HOST_CAPABILITIES
    );
    expect(getHostCapabilitiesForStyle(undefined)).toBe(
      SPEC_DEFAULT_HOST_CAPABILITIES
    );
  });

  it("differentiates claude and chatgpt capability presets", () => {
    // Two profiles MUST differ in at least one observable key — otherwise
    // host-style switching is cosmetic only and provides no signal to
    // widget authors testing cross-client.
    expect(getHostCapabilitiesForStyle("claude")).not.toEqual(
      getHostCapabilitiesForStyle("chatgpt")
    );
  });

  it("advertises no MCP Apps host capabilities for headless client styles", () => {
    expect(getHostCapabilitiesForStyle("n8n")).toEqual({});
    expect(getHostCapabilitiesForStyle("perplexity")).toEqual({});
  });

  it("uses the Copilot Desktop capabilities and fonts in widget previews", () => {
    const desktop = findHostStyle("github-copilot")?.mcp;
    const { mcpProfile } = seedHostTemplate("github-copilot");
    expect(desktop?.mcpAppsCapabilities).toMatchObject(
      mcpProfile?.apps?.mcpAppsOverrides
    );
    const css = desktop?.fontCss;
    expect(css).toContain('font-family:"Monaspace Neon"');
    expect(css).toContain("font-style:normal;font-weight:700");
  });

  it("enables verified Goose tool calls, resources, logging and text messaging", () => {
    expect(getHostCapabilitiesForStyle("goose")).toEqual({
      openLinks: {},
      serverTools: {},
      serverResources: {},
      logging: {},
      message: { text: {} },
    });
  });

  it("keeps Slack to its probed MCP Apps advertised surface", () => {
    expect(getHostCapabilitiesForStyle("slack")).toEqual({
      openLinks: {},
      serverTools: {},
      serverResources: {},
      logging: {},
    });
  });

  it("keeps VS Code 1.130 host capabilities faithful to the raw probe", () => {
    expect(getHostCapabilitiesForStyle("vscode")).toEqual({
      openLinks: {},
      serverTools: { listChanged: true },
      serverResources: { listChanged: true },
      logging: {},
      updateModelContext: {
        audio: {},
        image: {},
        resourceLink: {},
        resource: {},
        structuredContent: {},
      },
      downloadFile: {},
    });
  });

  it("resolves Goose shell tokens to concrete colors for the active theme", () => {
    const lightVars = GOOSE_HOST_STYLE.mcp.resolveStyleVariables("light");
    const darkVars = GOOSE_HOST_STYLE.mcp.resolveStyleVariables("dark");

    expect(lightVars["--color-text-primary"]).toBe("#3f434b");
    expect(darkVars["--color-text-primary"]).toBe("#ffffff");
    expect(darkVars["--color-background-primary"]).toBe("#22252a");
    expect(
      Object.values(darkVars).some(
        (value) => typeof value === "string" && value.includes("light-dark(")
      )
    ).toBe(false);
  });

  it("resolves VS Code shell tokens from the captured light and dark themes", () => {
    const lightVars = VSCODE_HOST_STYLE.mcp.resolveStyleVariables("light");
    const darkVars = VSCODE_HOST_STYLE.mcp.resolveStyleVariables("dark");

    expect(lightVars["--color-background-primary"]).toBe("#ffffff");
    expect(lightVars["--color-text-primary"]).toBe("#202020");
    expect(darkVars["--color-background-primary"]).toBe("#1e1e1e");
    expect(darkVars["--color-text-primary"]).toBe("#cccccc");
    expect(Object.keys(lightVars)).toHaveLength(76);
    expect(Object.keys(darkVars)).toHaveLength(76);
  });

  it("rejects duplicate host style ids", async () => {
    vi.resetModules();
    const { CLAUDE_HOST_STYLE, registerHostStyle } = await import("..");

    expect(() => registerHostStyle(CLAUDE_HOST_STYLE)).toThrow(
      /already registered/
    );
  });
});

describe("ChatGPT phone styles", () => {
  it.each(["chatgpt-ios", "chatgpt-android"] as const)(
    "%s injects the full surface minus the three methods the phones lack",
    (id) => {
      expect(getCompatRuntimeForStyle(id)).toEqual({
        injected: true,
        capabilities: {
          ...OPENAI_APPS_FULL_SURFACE,
          notifyIntrinsicHeight: false,
          setOpenInAppUrl: false,
          selectFiles: false,
        },
      });
    }
  );
});

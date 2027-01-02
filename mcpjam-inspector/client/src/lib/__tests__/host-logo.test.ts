import { describe, expect, it } from "vitest";
import {
  resolveHostLogo,
  resolveHostLogoByName,
  resolveHostStyleByName,
  UNKNOWN_HOST_LOGO,
} from "@/lib/host-logo";
import { getHostLogoSrc } from "@/lib/host-ui-metadata";

// Hosts don't persist the catalog template they came from, so both single-select
// client pickers infer the logo from the display name. They used to do it two
// different ways — an exact style-name match (HostCanvasSelector) and a regex hint
// table (HostCanvasSelector) — which made the same custom client render a
// different mark in each. This helper is the one resolver both now share.
describe("resolveHostLogoByName", () => {
  it("distinguishes Copilot Desktop, the CLI and Microsoft 365", () => {
    expect(resolveHostStyleByName("GitHub Copilot Desktop")).toBe(
      "github-copilot",
    );
    expect(resolveHostStyleByName("GitHub Copilot Desktop QA")).toBe(
      "github-copilot",
    );
    expect(resolveHostStyleByName("GitHub Copilot CLI")).toBe("copilot-cli");
    expect(resolveHostStyleByName("Microsoft 365 Copilot")).toBe("copilot");
    expect(resolveHostStyleByName("GitHub Copilot in VS Code")).toBe("vscode");
    expect(resolveHostStyleByName("GitHub Copilot")).toBeNull();
    expect(resolveHostLogoByName("GitHub Copilot")).toBe(UNKNOWN_HOST_LOGO);
  });

  it("falls back to the generic MCP mark for a name it cannot place", () => {
    expect(resolveHostLogoByName("Acme Internal Bot")).toBe(UNKNOWN_HOST_LOGO);
    // The return type is a plain string, so the blank cases have to resolve to
    // the mark too rather than falling through to undefined. `trim()` is what
    // the exact-match pass guards on, hence the whitespace-only case.
    expect(resolveHostLogoByName("")).toBe(UNKNOWN_HOST_LOGO);
    expect(resolveHostLogoByName("   ")).toBe(UNKNOWN_HOST_LOGO);
  });

  it("still places a decorated name via the hint table", () => {
    // The exact-match resolver alone returns null here.
    expect(resolveHostLogoByName("Cursor (staging)")).toContain("cursor");
    expect(resolveHostLogoByName("MCPJam #2")).toContain("mcp");
    expect(resolveHostLogoByName("Copilot two")).toContain("copilot");
  });

  it("places renamed Codex, AgentCore and n8n clients", () => {
    expect(resolveHostLogoByName("Codex")).toBe(getHostLogoSrc("codex"));
    expect(resolveHostLogoByName("Codex QA")).toBe(getHostLogoSrc("codex"));
    expect(resolveHostLogoByName("AgentCore QA")).toBe(
      getHostLogoSrc("agentcore"),
    );
    expect(resolveHostLogoByName("n8n QA")).toBe(getHostLogoSrc("n8n"));
    expect(resolveHostStyleByName("Codex QA")).toBe("codex");
  });

  it("places renamed Le Chat and mcp-jam clients", () => {
    expect(resolveHostLogoByName("Le Chat QA")).toBe(getHostLogoSrc("mistral"));
    expect(resolveHostLogoByName("mcp-jam QA")).toBe(getHostLogoSrc("mcpjam"));
    // "Single chat" contains "le chat".
    expect(resolveHostStyleByName("Single chat bot")).toBeNull();
  });

  it("places a plain known name", () => {
    expect(resolveHostLogoByName("Claude")).toContain("claude");
  });

  it("routes Claude Desktop through its own id, not the bare /claude/ hint", () => {
    // The hint table is ordered, and `/claude/i` would swallow this name and
    // hand back the web app's mark — the same trap claude-code and cursor-cli
    // are ordered around. Asserted against `getHostLogoSrc("claude-desktop")`
    // rather than a filename, so it survives the asset being renamed or
    // repointed without turning into a spelling test.
    expect(resolveHostLogoByName("Claude Desktop")).toBe(
      getHostLogoSrc("claude-desktop"),
    );
    expect(resolveHostLogoByName("claude-desktop")).toBe(
      getHostLogoSrc("claude-desktop"),
    );
    // Claude Code sits above it in the table and must be unaffected.
    expect(resolveHostLogoByName("Claude Code")).toBe(
      getHostLogoSrc("claude-code"),
    );
  });

  it.each(["Grok Build", "Cursor"])("distinguishes %s from its CLI", (name) => {
    expect(resolveHostStyleByName(name)).toBe("cursor");
    expect(resolveHostStyleByName(`${name} Client`)).toBe("cursor");
    expect(resolveHostStyleByName(`${name} CLI`)).toBe("cursor-cli");
    expect(resolveHostStyleByName(`${name}-cli (QA)`)).toBe("cursor-cli");
  });

  it("places Grok Build as Cursor, not Grokbot", () => {
    expect(resolveHostStyleByName("grok-build")).toBe("cursor");
    expect(resolveHostLogoByName("Grok Build")).toBe(getHostLogoSrc("cursor"));
    expect(resolveHostStyleByName("Grokbot")).toBe("grokbot");
  });

  it("routes each variant client's name to its own id, not its family's", () => {
    // Same ordering trap as Claude Desktop: the bare /claude code/ and
    // /chatgpt/ hints would swallow these names.
    expect(resolveHostStyleByName("Claude Code Desktop")).toBe(
      "claude-code-desktop",
    );
    expect(resolveHostStyleByName("Claude Code Web")).toBe("claude-code-web");
    expect(resolveHostStyleByName("Claude iOS")).toBe("claude-ios");
    expect(resolveHostStyleByName("Claude Android")).toBe("claude-android");
    expect(resolveHostStyleByName("ChatGPT Desktop")).toBe("chatgpt-desktop");
    expect(resolveHostStyleByName("ChatGPT iOS")).toBe("chatgpt-ios");
    expect(resolveHostStyleByName("ChatGPT Android")).toBe("chatgpt-android");
    expect(resolveHostStyleByName("ChatGPT Work")).toBe("chatgpt-work");
    expect(resolveHostStyleByName("ChatGPT Work Desktop")).toBe(
      "chatgpt-work-desktop",
    );
    expect(resolveHostStyleByName("Codex CLI")).toBe("codex-cli");
    expect(resolveHostStyleByName("Grokbot")).toBe("grokbot");
    expect(resolveHostStyleByName("Grokbot via Cursor")).toBe("grokbot");
    expect(resolveHostStyleByName("Cursor - Grok")).toBe("grokbot");
    expect(resolveHostStyleByName("Gemini - Grok")).toBe("gemini");
    expect(resolveHostStyleByName("Muse")).toBe("muse");
    // The families themselves are unaffected.
    expect(resolveHostStyleByName("ChatGPT")).toBe("chatgpt");
    expect(resolveHostStyleByName("Claude Code")).toBe("claude-code");
  });
});

describe("resolveHostLogo", () => {
  it.each(["claude", "chatgpt"])("uses the %s logo for a renamed web client", (host) => {
    expect(resolveHostLogo({ name: "Browser QA", hostStyle: `web-${host}` })).toBe(
      getHostLogoSrc(host),
    );
  });

  it("uses the saved style over a name it cannot place", () => {
    expect(resolveHostLogo({ name: "Codex QA", hostStyle: "codex" })).toBe(
      getHostLogoSrc("codex"),
    );
  });

  it("falls back to the name when the style is absent or unregistered", () => {
    expect(resolveHostLogo({ name: "Cursor (staging)" })).toBe(
      resolveHostLogoByName("Cursor (staging)"),
    );
    expect(
      resolveHostLogo({ name: "Acme Internal Bot", hostStyle: "not-a-style" }),
    ).toBe(UNKNOWN_HOST_LOGO);
  });
});

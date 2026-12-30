/**
 * OpenCode in a terminal, on the real OpenCode runtime. MCPJam's client runs
 * its MCP tools, as it does Codex's.
 *
 * The identity and pagination come from run 96WD-3TDA on OpenCode 2.5.1.
 * Capabilities stay an empty set rather than the SDK default, which would
 * claim MCP Apps, and nothing is advertised to a View. The other defaults
 * follow the Claude Code and Codex CLI templates. Kept in lockstep with the
 * backend template.
 */
import { MCPJAM_EVENTS_EXTENSION_ID } from "../events-support.js";
import { emptyHostConfigInputV2 } from "./empty-input.js";
import type { HostTemplate } from "./seed-host-template.js";

export const OPENCODE_TEMPLATE: HostTemplate = {
  id: "opencode",
  label: "OpenCode",
  description: "The OpenCode coding agent in a terminal. No widget rendering.",
  seed: () => {
    const base = emptyHostConfigInputV2({
      hostStyle: "opencode",
      // OpenCode runs Anthropic models through MCPJam's lease. Like the Claude
      // Code template, a hosted Haiku: the one OpenCode's pin is verified on.
      modelId: "anthropic/claude-haiku-4.5",
      temperature: 1.0,
      // New clients ask before a tool runs; saved clients keep theirs.
      requireToolApproval: true,
      // OpenCode does its own discovery; recorded as on, as for Codex CLI.
      progressiveToolDiscovery: true,
      harness: "opencode",
      computer: { kind: "personal" },
      // MCPJam's outer limit, as on the other harness CLI templates.
      connectionDefaults: { headers: {}, requestTimeout: 300_000 },
    });
    base.clientCapabilities = {};
    base.hostCapabilitiesOverride = {};
    base.mcpProfile = {
      profileVersion: 1,
      extensions: { [MCPJAM_EVENTS_EXTENSION_ID]: { push: true } },
      // It walked every tools/list page.
      paginationTraversal: "full",
      initialize: { clientInfo: { name: "opencode", version: "2.5.1" } },
    };
    return base;
  },
};

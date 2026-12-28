/**
 * `@mcpjam/sdk/host-config` — PUBLIC type surface.
 *
 * MCP-protocol vocabulary for the developer-facing `Host` API. These names are
 * what an external agent author sees; the internal storage-row vocabulary
 * (`HostConfigInputV2`, `mcpProfile`, schema versions) stays in `./types.ts`
 * and `./canonicalize.ts` and is reached only through `Host`.
 *
 * Wire compatibility (option b): the internal canonical shape keeps the
 * on-disk field name `mcpProfile`, but `HostJson` deliberately exposes public
 * vocabulary (`mcp`). A small mapper in `./host.ts` bridges the two so the
 * storage-row canonical JSON + hash stay stable.
 */

import type {
  CspDomainSet,
  SystemPromptDefault,
  HostConfigComputer,
  HostConfigConnectionDefaults,
  HostConfigMcpProfileV1,
  HostConfigSkillSelection,
  RunnableHarness as Harness,
  HostStyleId,
  McpAppsCapabilities,
  McpProtocolVersion,
  McpToolResultImageRendering,
  McpToolResultImageRenderingPolicy,
  McpToolResultImageRenderPlacement,
  ModelVisibleMcpToolResults,
  ModelVisibleStructuredContent,
  OpenAiAppsCapabilities,
  ServerId,
  ToolParamHeaderMirroring,
  PaginationTraversalMode,
  MrtrSupport,
} from "./types.js";

export type {
  McpProtocolVersion,
  McpToolResultImageRendering,
  McpToolResultImageRenderingPolicy,
  McpToolResultImageRenderPlacement,
  ServerId,
  HostStyleId,
  Harness,
  CspDomainSet,
  SystemPromptDefault,
  OpenAiAppsCapabilities,
  McpAppsCapabilities,
  ModelVisibleMcpToolResults,
  ModelVisibleStructuredContent,
  ToolParamHeaderMirroring,
  PaginationTraversalMode,
  MrtrSupport,
};

/**
 * Computer attached to a host, as it appears on a NORMALIZED snapshot. This
 * is the RESOURCE attachment only; the capabilities the model gets on it
 * (e.g. `bash`) are granted via `builtInToolIds`.
 *
 * `kind: "personal"` is the cloud workstation — one machine per
 * (project, user) — and the only kind you can author.
 * `kind: "ephemeral"` is a per-run box the platform mints itself (eval runs
 * boot one per iteration from the run's frozen environment image). It can
 * appear when you READ a snapshot back; it is not something you write, so
 * treat an ephemeral computer as read-only snapshot data. See
 * {@link HostComputerInput} for the authoring shape.
 */
export type HostComputer = HostConfigComputer;

/**
 * Input-tolerant computer shape for the Host builder / JSON snapshots: the
 * legacy `toolset` key is accepted (and dropped by the canonicalizer) so
 * pre-existing programmatic callers keep compiling. New code should write
 * `{ kind: "personal" }` and grant capabilities via `builtInToolIds`.
 *
 * Deliberately NOT an alias of the canonical {@link HostComputer}: authoring
 * is personal-only. `"ephemeral"` is minted by the platform at a run-snapshot
 * boundary and is never authored, so it is absent from every input type.
 */
export type HostComputerInput = {
  kind: "personal";
  toolset?: "bash";
  workdir?: string;
};

/**
 * Skill selection policy for a host (OpenAI plugin import).
 * Absent → legacy all-visible behavior. `{ mode: "all-visible" }` is the
 * explicit spelling of the same behavior and normalizes away at `toJSON()`;
 * `{ mode: "explicit", skillIds }` — including an empty `skillIds`
 * ("explicitly no skills") — is preserved. Plugin-imported skills are
 * ordinary materialized skill rows, selectable by id here like any
 * standalone skill (the UI groups them by plugin provenance).
 */
export type HostSkillSelection = HostConfigSkillSelection;

/** Per-host connection defaults (headers + request timeout in ms). */
export type HostConnectionDefaults = HostConfigConnectionDefaults;

/**
 * A host's MCP settings — the host-facing rename of the internal `mcpProfile`.
 * Spec-aligned vocabulary: `protocolVersion`, `initialize` (clientInfo,
 * supported versions), and `apps` (sandbox, ui/initialize hostInfo, compat
 * runtime, MCP-Apps overrides). The internal schema-version marker
 * (`profileVersion`) is supplied by the SDK; authors never set it.
 */
export type HostMcp = Omit<
  HostConfigMcpProfileV1,
  "profileVersion" | "mcpProtocolVersion"
> & {
  /** Automatic negotiation or one concrete host-default wire pin. */
  protocolVersion?: McpProtocolVersion | "auto";
};

/**
 * The normalized host configuration returned by `Host.toJSON()`.
 *
 * Pure public vocabulary — no implementation names leak here: `mcp` (not
 * `mcpProfile`), `style`/`model`/`servers`, and no `schemaVersion`/
 * `profileVersion` markers. It is normalized (sorted, deduped, derived) and
 * round-trips: `new Host(host.toJSON())` reproduces an equivalent host. The
 * internal content-addressed wire form (which the backend stores) is
 * deliberately not exposed.
 */
export interface HostJson {
  style: HostStyleId;
  model: string;
  systemPrompt: string;
  systemPromptDefault?: SystemPromptDefault;
  temperature: number;
  requireToolApproval: boolean;
  requireNativeToolDiscovery?: boolean;
  progressiveToolDiscovery?: boolean;
  respectToolVisibility?: boolean;
  runUnloadedToolCalls?: boolean;
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
  /** Human-facing rendering policy for MCP tool-returned images. */
  mcpToolResultImageRendering?: McpToolResultImageRendering;
  /** Computer attached to this host; absent ⇒ none. Normalized: `null` input
   * never survives to `HostJson`. Authored hosts are always `"personal"`;
   * a snapshot read back from a platform run may carry `"ephemeral"`. */
  computer?: HostComputer;
  /** Which harness runs the turn; absent ⇒ emulated. `"claude-code"` runs the
   * turn in a real Claude Code runtime (requires an attached `computer`). */
  harness?: Harness;
  /** Run a vendor harness while preserving this host's MCPJam client. */
  agentLoop?: Harness;
  servers: ServerId[];
  optionalServers: ServerId[];
  /** Skill selection. Absent ⇒ legacy all-visible. Normalized:
   * only the explicit variant survives to `HostJson` (`all-visible` collapses
   * to absent — the type enforces it); `skillIds: []` means "explicitly no
   * standalone skills". */
  skillSelection?: Extract<HostSkillSelection, { mode: "explicit" }>;
  connectionDefaults: HostConnectionDefaults;
  clientCapabilities: Record<string, unknown>;
  hostContext: Record<string, unknown>;
  hostCapabilitiesOverride?: Record<string, unknown>;
  chatUiOverride?: Record<string, unknown>;
  mcp?: HostMcp;
  serverOverrides?: Record<string, HostServerOverride>;
}

/** Per-server connection override (host-facing field names). */
export interface HostServerOverride {
  headers?: Record<string, string>;
  requestTimeout?: number;
  protocolVersion?: McpProtocolVersion;
}

/**
 * Optional initial configuration for `new Host(init?)`. Every field is
 * type-optional so the imperative pattern works (`new Host(); host.style =
 * "..."; host.model = "..."`), but `style` and `model` are **required at
 * use** — `toJSON()` throws if either is missing. The SDK deliberately ships
 * no default `style` (so an external author isn't silently opted into MCPJam
 * product chrome) and no default `model`. After construction every field is
 * also accessible as a mutable property on the `Host` instance (e.g.
 * `host.mcp.protocolVersion = "..."`, `host.servers.push(...)`).
 */
export interface HostInit {
  /**
   * Host style id (e.g. "mcpjam", "claude", "chatgpt"). Required at
   * `toJSON()`; no SDK default. **Product knob, not SEP-1865** — selects
   * which host-style preset (chrome, capability defaults, compat-runtime
   * shims) the inspector applies.
   */
  style?: HostStyleId;
  /** LLM model id (e.g. "anthropic/claude-sonnet-4-6"). Required at `toJSON()`; no SDK default. */
  model?: string;
  systemPrompt?: string;
  systemPromptDefault?: SystemPromptDefault;
  /** Sampling temperature. Default: 0.7. */
  temperature?: number;
  requireToolApproval?: boolean;
  requireNativeToolDiscovery?: boolean;
  /**
   * Progressive MCP tool discovery (the search/load meta-tools). `true` on,
   * `false` off. `HostRunner` reads unset as off; a saved client or host
   * template means Auto by it, which `runWithClient` and `mcpjam test --host`
   * apply: on once the tools reach 30 or about 10k tokens of definitions.
   */
  progressiveToolDiscovery?: boolean;
  /** SEP-1865 `_meta.ui.visibility` filtering. Undefined → spec default. */
  respectToolVisibility?: boolean;
  runUnloadedToolCalls?: boolean;
  /** Host policy for model visibility of MCP tool-result content/resources. */
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
  /** Human-facing rendering policy for MCP tool-returned images. */
  mcpToolResultImageRendering?: McpToolResultImageRendering;
  /**
   * Attach a personal cloud workstation (chat `bash` tool + web terminal).
   * Absent or `null` ⇒ no computer; `null` is accepted so an editor can
   * clear the field and is normalized away at `toJSON()`. Personal-only —
   * the platform's `"ephemeral"` kind is not authorable.
   */
  computer?: HostComputerInput | null;
  /**
   * Which harness runs the turn; absent ⇒ emulated (MCPJam's own loop). Set to
   * `"claude-code"` to run the turn inside a real Claude Code runtime via the
   * AI SDK harness. The harness runs in the host's attached `computer` (E2B),
   * so a computer is required when this is set.
   */
  harness?: Harness;
  /** Run a vendor harness while preserving this host's MCPJam client. */
  agentLoop?: Harness;
  /** Required servers this host connects to. */
  servers?: ServerId[];
  /** Optional (auto-connect-if-available) servers. */
  optionalServers?: ServerId[];
  /** Skill selection. Absent (or `{ mode: "all-visible" }`) ⇒
   * legacy all-visible behavior; `{ mode: "explicit", skillIds }` restricts
   * to the listed skills (`[]` = explicitly none). */
  skillSelection?: HostSkillSelection;
  connectionDefaults?: Partial<HostConnectionDefaults>;
  clientCapabilities?: Record<string, unknown>;
  hostContext?: Record<string, unknown>;
  /**
   * Override the SEP-1865 MCP-Apps `hostCapabilities` blob advertised in
   * `ui/initialize`. `undefined` = use the host-style preset; `{}` =
   * advertise nothing (hashes distinctly from `undefined`). Used to *cap*
   * what a host advertises (e.g. drop `serverTools` to block widget→server
   * tool proxying), never to grant capabilities the preset doesn't already
   * support.
   */
  hostCapabilitiesOverride?: Record<string, unknown>;
  /** Override the chat-UI surface (logo, fonts, …). */
  chatUiOverride?: Record<string, unknown>;
  /** The host's MCP settings. */
  mcp?: HostMcp;
  /** Per-server connection overrides, keyed by server id. */
  serverOverrides?: Record<string, HostServerOverride>;
}

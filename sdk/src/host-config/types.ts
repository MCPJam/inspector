/**
 * HostConfig v2 — portable type surface.
 *
 * SOURCE OF TRUTH. This module is the canonical home of the host-config
 * shape, canonicalizer, and hash.
 *
 * The canonicalizer is no longer hand-mirrored: mcpjam-backend PR #409
 * collapsed the mirror into a one-import delegation, so
 * `convex/lib/hostConfigV2.ts` IMPORTS `canonicalizeHostConfigV2` from
 * `@mcpjam/sdk/host-config/internal`. There is exactly one canonicalizer and
 * one golden-vector fixture (`sdk/tests/host-config-parity.test.ts`) — no
 * cross-repo parity ritual, and nothing to regenerate unless you
 * intentionally change an existing vector's canonical output.
 *
 * The backend does still hand-mirror the TYPES and, more importantly, keeps
 * an explicit persistence projection that copies known fields onto the stored
 * document. A new optional field added here is hashed by the shared
 * canonicalizer but will NOT be persisted until that projection and the
 * Convex validator learn about it — so ship the backend half in the same
 * change set as anything that must round-trip.
 *
 * Pure + browser-safe: no `convex/values`, no `ctx.db`, no Node-only APIs.
 */

import {
  isStatelessProtocolVersion,
  type McpProtocolVersion,
} from "../mcp-client-manager/mcp-protocol-version.js";
import type {
  AuthChallengeAction,
  ToolResultAuthChallengeTrigger,
  UnauthorizedChallengeTrigger,
} from "../mcp-client-manager/auth-challenge.js";
import type { VersionNegotiationPreference } from "../mcp-client-manager/version-negotiation.js";

import type { ModelSelection } from "./model-selection.js";
import type { HostConfigPluginExtensionBehaviorV1 } from "./plugin-extension-behavior.js";

export type { McpProtocolVersion };

/**
 * Identifier of a host-config host style. Storage is a free-form string —
 * the canonical "what's a registered host" check lives in the inspector
 * client's `lib/host-styles` registry, not here. Treated as an opaque
 * pointer into that registry so users can register custom hosts (BYO)
 * without a backend deploy.
 */
export type HostConfigStyle = string;

/**
 * Public alias of {@link HostConfigStyle}. **Intentionally `string`**, not a
 * closed union — the host registry is extensible (users can register custom
 * host styles via the client's `lib/host-styles` registry without an SDK or
 * backend deploy). Don't "tighten" this to `'mcpjam' | 'claude' | 'chatgpt'`;
 * it would break BYO hosts.
 *
 * The MCP Apps rendering style. A client's protocol behavior and capabilities
 * live in `mcpProfile`; read them through their feature's resolver, not by
 * comparing styles.
 */
export type HostStyleId = HostConfigStyle;

/**
 * Opaque MCP server identifier. The backend brands this as `Id<'servers'>`;
 * the portable core treats it as a plain string because the canonicalizer
 * only sorts/dedupes serverIds — it never dereferences them.
 */
export type ServerId = string;

export const HOST_CONFIG_SCHEMA_VERSION_V2 = 2;

/**
 * Every harness id the persistence layer accepts. This is the portable
 * **persistence-contract source of truth**: the inspector's server registry and
 * the backend's hand-mirrored validator each assert parity with this list (so the
 * copies can't silently drift), and the canonicalizer rejects anything not in it.
 * Adding a runtime is a one-line addition here + a registry adapter + tests —
 * never a schema migration (absent ⇒ emulated still hashes byte-identically).
 */
export const HARNESS_IDS = [
  "claude-code",
  "codex",
  "cursor",
  "copilot-cli",
  "opencode",
  "claude-web",
  "chatgpt-web",
] as const;

/**
 * Which real agent **harness** runs a host's turn. Absent ⇒ the MCPJam
 * **emulated** loop — the only historical behavior, so pre-feature rows hash
 * byte-identically (the key is simply never written). `"claude-code"` runs the
 * turn inside a real Claude Code runtime via the AI SDK harness; `"codex"` runs
 * OpenAI Codex; `"cursor"` runs the Cursor CLI (`cursor-agent`) over ACP;
 * `"opencode"` runs OpenCode through the published AI SDK adapter, with MCPJam
 * host-executed tools and a platform-brokered Anthropic lease.
 * `"claude-web"` and `"chatgpt-web"` drive the vendor's own website in a
 * browser on a project's web account; the vendor's MCP client reaches the
 * servers through MCPJam's forwarding endpoint.
 * Extensible to additional runtimes (e.g. `"pi"`) later without a schema
 * migration.
 */
export type Harness = (typeof HARNESS_IDS)[number];

/** Type guard — the single membership check every layer routes through. */
export function isHarness(value: unknown): value is Harness {
  return (
    typeof value === "string" &&
    (HARNESS_IDS as readonly string[]).includes(value)
  );
}

export type McpToolResultImageRenderPlacement = "none" | "collapsed" | "inline";

export type McpToolResultImageRenderingPolicy = {
  placement?: McpToolResultImageRenderPlacement;
  directContent?: {
    image?: boolean;
  };
  embeddedResources?: {
    blob?: {
      image?: boolean;
    };
  };
  linkedResources?: {
    blob?: {
      image?: boolean;
    };
  };
};

export type McpToolResultImageRendering = McpToolResultImageRenderingPolicy;

/**
 * Permissions Policy feature tokens corresponding to the four
 * SEP-1865 spec permissions. These are the KEBAB-CASE browser tokens
 * (as they appear in iframe `allow=` attributes), NOT the camelCase
 * mcpProfile.permissions.allow keys. The canonicalizer uses this list to
 * drop these features from `allowFeatures` (they belong in
 * `permissions.allow`).
 *
 * Naming gap (intentional): `permissions.allow.clipboardWrite` (camel,
 * spec field name) ↔ `allowFeatures["clipboard-write"]` (kebab,
 * Permissions Policy token). Do NOT normalize casing on either side.
 */
export const SEP_1865_PERMISSION_FEATURES = [
  "camera",
  "microphone",
  "geolocation",
  "clipboard-write",
] as const;

export type HostConfigConnectionDefaults = {
  headers: Record<string, string>;
  requestTimeout: number;
};

// A CSP "domain set" — four parallel allowlists keyed by CSP directive
// family (SEP-1865 is allowlist-only; there's no deny concept). Canonicalized
// as a set (trimmed, deduped, sorted) so policies that differ only in array
// order hash identically.
/**
 * Whether the simulated client mirrors `x-mcp-header`-annotated tool
 * arguments into `Mcp-Param-*` HTTP headers on `tools/call`
 * (SEP-2243, integrated into MCP `2026-07-28`).
 *
 * - `"mirror"` — spec-conforming, and the behavior you get when the field is
 *   absent. Declared arguments ride as `Mcp-Param-{Name}` headers.
 * - `"omit"` — simulate a NON-conforming client that never sends them. Real
 *   clients in the wild are uneven here (browser clients never mirror;
 *   MCPJam itself didn't until #3620), so this is how you check what your
 *   server does when the headers don't arrive — including whether it answers
 *   `-32020 HeaderMismatch` rather than silently serving the request.
 *
 * A property of the simulated CLIENT, not of one server, so it lives here
 * rather than on `serverConnectionOverrides`. An enum rather than a boolean
 * to leave room for future modes (e.g. a deliberately-corrupt value).
 */
export type ToolParamHeaderMirroring = "mirror" | "omit";

/** The permitted {@link ToolParamHeaderMirroring} literals, for validation. */
export const TOOL_PARAM_HEADER_MIRRORING_MODES = [
  "mirror",
  "omit",
] as const satisfies readonly ToolParamHeaderMirroring[];

// ── Client-conformance knobs ──────────────────────────────────────────
//
// Siblings of `toolParamHeaderMirroring`: each field models a way REAL
// clients differ from each other, so a server author can see their server
// through a specific client's eyes. Shared rules:
//
// - Absent = the spec-conforming/full behavior, and the field is OMITTED
//   from canonical output, so pre-feature rows keep their hash. The
//   conforming literal is storable but hashes distinctly; UIs write absence.
// - Each knob is a property of the simulated CLIENT, so it lives here
//   rather than on `serverConnectionOverrides`.
// - Enforcement is era- and transport-scoped: a knob whose mechanism
//   doesn't exist on the negotiated era (or on stdio) is silently inert.
//
// Deliberately NOT modeled here (each was considered and rejected):
// - `Mcp-Method`/`Mcp-Name` emission — the official client attaches these
//   on every modern enveloped request with no browser carve-out, so every
//   SDK-built client sends them. (Only `Mcp-Param-*` mirroring is browser-
//   gated, which is why `toolParamHeaderMirroring` exists and this does
//   not.) "What does my server do without them" is conformance-harness
//   territory, which already sends hostile frames outside the client.
// - A vestigial `Mcp-Session-Id`, or per-request `_meta` sent only on the
//   first request — no real client does either; the SDKs handle both.
// - `requestState` echo fidelity — synthetic fault injection against the
//   server's integrity check; belongs to the conformance harness.
// - Elicitation form/url support — already modeled, as
//   `clientCapabilities.elicitation.{form,url}`. Do not duplicate it here.
//
// list_changed handling used to sit on this list (a stale tool list looked
// like an anti-feature for a debugger). It is now modeled after all, as
// `toolListChanged` on the profile below: `listens: false` refuses the
// standalone listen channel, and `refetches: false` drops
// `notifications/tools/list_changed` so the cached `tools/list` stays stale —
// the stale list IS what a server author needs to see from such a host.

/**
 * How the simulated client walks paginated list results (`tools/list`,
 * `resources/list`, `resources/templates/list`, `prompts/list`).
 *
 * - `"full"` — follow `nextCursor` to exhaustion (spec-conforming client
 *   behavior, and what an ABSENT field means).
 * - `"firstPageOnly"` — treat page one as the complete result, the way
 *   several real hosts notoriously do. Lets a server author answer "do my
 *   important tools survive a first-page-only host?".
 *
 * Deliberate interaction: the SEP-2243 `Mcp-Param-*` mirroring source is
 * the aggregated list cache, so under this mode params are mirrored only
 * for page-one tools — which is exactly how such a client really behaves.
 *
 * Era- and transport-agnostic: pagination has existed since `2025-03-26`,
 * and the enforcement seam is a transport wrapper (not the fetch layer), so
 * it applies on stdio as well as Streamable HTTP. Only the cursor-less
 * aggregation is truncated — an explicit-cursor request is the debugger's
 * own manual paging, not something the emulated client did.
 */
export type PaginationTraversalMode = "full" | "firstPageOnly";

/** The permitted {@link PaginationTraversalMode} literals, for validation. */
export const PAGINATION_TRAVERSAL_MODES = [
  "full",
  "firstPageOnly",
] as const satisfies readonly PaginationTraversalMode[];

/**
 * Whether the simulated client drives MRTR (multi-round tool result) at
 * all — i.e. whether it understands `resultType: "input_required"` and
 * retries the original request with `inputResponses`, or treats the result
 * as terminal. Real clients differ on whether they implement the 2026
 * pattern at all, which is the fact this models.
 *
 * - `"full"` — drive `input_required` rounds (and what an ABSENT field
 *   means).
 * - `"none"` — no MRTR: the modern connection must not advertise a
 *   capability the MRTR bridge would have to fulfill (advertise = enforce),
 *   and an `input_required` result surfaces to the caller instead of
 *   silently looping.
 *
 * WHICH elicitation modes an MRTR-capable client fulfills is a separate,
 * already-modeled fact: `clientCapabilities.elicitation.{form,url}`.
 * This knob is only about the retry loop existing.
 */
export type MrtrSupport = "full" | "none";

/** The permitted {@link MrtrSupport} literals, for validation. */
export const MRTR_SUPPORT_MODES = [
  "full",
  "none",
] as const satisfies readonly MrtrSupport[];

// ── Mid-session sign-in ("lazy authentication") knobs ─────────────────
//
// Four sibling fields on the profile below say how the simulated client
// reacts when a server refuses a call until the user signs in. The value
// unions and their permitted-literal arrays live with the recognition code in
// `../mcp-client-manager/auth-challenge.ts` (`AuthChallengeAction`,
// `UnauthorizedChallengeTrigger`, `ToolResultAuthChallengeTrigger`), which
// also owns the absent values (`AUTH_CHALLENGE_POLICY_DEFAULTS`) and the
// reader (`authChallengePolicyFrom`). They are not redefined here.
//
// - `unauthorizedChallenge` / `unauthorizedChallengeTrigger` — an HTTP `401`
//   on a request (MCP authorization spec). Absent = act on it (`"prompt"`)
//   whatever the 401 carries (`"any"`), as the reference SDK client does.
// - `toolResultAuthChallenge` / `toolResultAuthChallengeTrigger` — a `200`
//   tool result with `isError: true` and `_meta["mcp/www_authenticate"]`
//   (OpenAI's contract).
//
// ASYMMETRY, on purpose: for the `_meta` pair the absent action is the one
// that does NOT act (`"passthrough"`), because the `_meta` challenge is not in
// the MCP spec, so a spec-conforming client treats it as an ordinary error.
// That keeps the shared rule above (absent = spec-conforming) true for all
// four fields. A host that honors `_meta` writes `toolResultAuthChallenge`;
// the absent trigger is then OpenAI's own rule.
//
// Each trigger only narrows its action: it is inert while that action is
// `"passthrough"`. A 403 `insufficient_scope` is outside these knobs (every
// host steps up on it). The `401` pair has no mechanism on stdio, so it is
// inert there; the `_meta` pair rides the tool result and applies on any
// transport.

/**
 * Which cancellation leaf a connection on `version` is governed by.
 *
 * The two leaves are measured per era, but a CONNECTION only ever speaks one,
 * so the leaf is resolved once — where the version is already known — and the
 * client is handed a single yes/no. It never has to ask the live connection
 * what era it landed on.
 *
 * An unresolved version (`"auto"`, or absent) reads as `"modern"`: auto
 * negotiates newest-first, so that is the era such a connection lands on
 * against any server that supports it.
 */
export function cancellationLeafForVersion(
  version: string | undefined
): "legacy" | "modern" {
  if (version === undefined || version === "auto") return "modern";
  return isStatelessProtocolVersion(version) ? "modern" : "legacy";
}

/**
 * The conformance-knob keys shared verbatim between the public `HostMcp`
 * authoring shape and the internal `mcpProfile` (same names on both sides),
 * so the profile ⇄ HostMcp round-trip helpers can copy them in one loop
 * instead of a hand-maintained block per knob. `toolParamHeaderMirroring`
 * predates this list and is copied individually at its call sites.
 */
export const CONFORMANCE_PROFILE_KEYS = [
  "paginationTraversal",
  "mrtrSupport",
  "toolCallCancellation",
  "toolListChanged",
  "unauthorizedChallenge",
  "unauthorizedChallengeTrigger",
  "toolResultAuthChallenge",
  "toolResultAuthChallengeTrigger",
  "versionNegotiation",
] as const;

/**
 * The OpenAI plugin extensions a client can offer, one toggle each, stored
 * under `mcpProfile.apps.pluginExtensions.capabilities`. Order is the order
 * the client editor lists them in; the canonical form sorts keys.
 */
export const PLUGIN_EXTENSION_CAPABILITY_KEYS = [
  "sidebarApps",
  "conversationPanels",
  "fileViewers",
  "fileResources",
  "localFiles",
  "settings",
  "displayModes",
  "deepLinks",
  "modelContext",
  "messages",
  "mentions",
  "forms",
  "onboarding",
] as const;
export type PluginExtensionCapabilityKey =
  (typeof PLUGIN_EXTENSION_CAPABILITY_KEYS)[number];

/**
 * Per-client "OpenAI plugin extensions" setting. `enabled` is the master
 * switch. `capabilities` and `behavior` are sparse: an absent key means the
 * client style's default (`PLUGIN_EXTENSION_STYLE_DEFAULTS`), so only choices
 * that differ from it need to be stored. The whole object absent means "use
 * the client style's default" for the master switch too.
 */
export type HostConfigPluginExtensionsV1 = {
  behavior?: HostConfigPluginExtensionBehaviorV1;
  capabilities?: Partial<Record<PluginExtensionCapabilityKey, boolean>>;
  enabled: boolean;
};

/**
 * Per-client budgets for the context a plugin App pushes with
 * `ui/update-model-context`. Every key is optional: absent means MCPJam's
 * default (`MODEL_CONTEXT_POLICY_DEFAULTS`). No version field, because an
 * eval pins the content-addressed `hostConfigId` instead.
 */
export type HostConfigModelContextPolicyV1 = {
  /** UTF-8 bytes of one update's `{ content, structuredContent }`. */
  updateMaxBytes?: number;
  /** Content blocks in one update. */
  maxBlocks?: number;
  /** UTF-8 bytes of every App context one turn carries. */
  turnMaxBytes?: number;
};

export type CspDomainSet = {
  connectDomains?: string[];
  resourceDomains?: string[];
  frameDomains?: string[];
  baseUriDomains?: string[];
};

// Versioned envelope for host-level MCP state. Designed so the MCP spec
// can evolve under `extensions` or a future `profileVersion: 2` without
// adding new columns. The backend stores intent; the inspector SDK enforces
// sandbox policy when it builds the proxy CSP. Domain syntax is intentionally
// NOT validated here — that's a UI/SDK concern.
export type HostConfigMcpProfileV1 = {
  profileVersion: 1;
  // Host-default protocol selection. `"auto"` negotiates at connect time;
  // concrete revisions pin that exact wire era. Per-server pins live on
  // serverConnectionOverrides and win over this default.
  mcpProtocolVersion?: McpProtocolVersion | "auto";
  // How the client negotiates while `mcpProtocolVersion` is absent, in place
  // of Auto: `"legacy-first"` is Cursor CLI's measured handshake (see
  // `version-negotiation.ts`). Inert beside any `mcpProtocolVersion`, an
  // explicit `"auto"` included. Absent = Auto, omitted from canonical output.
  versionNegotiation?: VersionNegotiationPreference;
  // Whether the simulated client mirrors `x-mcp-header` tool arguments into
  // `Mcp-Param-*` request headers (SEP-2243). Absent → `"mirror"`, the
  // spec-conforming default; `"omit"` simulates a non-conforming client so a
  // server can be tested against one. Host-level on purpose — conformance is
  // a property of the client, not of an individual server.
  toolParamHeaderMirroring?: ToolParamHeaderMirroring;
  // Client-conformance knobs (siblings of `toolParamHeaderMirroring`; see
  // the type docblocks above for per-knob semantics, and for the list of
  // knobs deliberately NOT modeled). Absent always means "spec-conforming"
  // and is omitted from canonical output.
  paginationTraversal?: PaginationTraversalMode;
  // Whether the client drives MRTR retry rounds at all. WHICH elicitation
  // modes it fulfills stays in `clientCapabilities.elicitation`.
  mrtrSupport?: MrtrSupport;
  // Whether cancelling an in-flight tool call reaches the server, or only ends
  // the turn locally while the server runs it to completion.
  //
  // Measured PER ERA, because a host really can be right on one and wrong on
  // the other: MCPJam sent `notifications/cancelled` correctly on 2025 while
  // never aborting the stream on 2026 (inspector#4474). Through the 2026
  // migration that split is common, and one boolean cannot say it.
  //
  // A record of independently measured leaves, like `toolListChanged` — absent
  // per leaf is the conforming answer, so a fully cancelling client writes
  // nothing and only an explicit `false` is ever stored.
  //
  // The era selects the leaf, not the transport: a 2026 stdio connection is
  // `modern` even though its mechanism is `notifications/cancelled`. What is
  // modeled is whether the host cancels on that era's connections, not which
  // message it sends.
  toolCallCancellation?: {
    /** Every 2025 revision. */
    legacy?: boolean;
    /** `2026-07-28`. */
    modern?: boolean;
  };
  // How the client handles `notifications/tools/list_changed` (probe-measured;
  // MCP spec "List Changed Notification" under server/tools, every revision
  // since 2024-11-05). Two independently-measured facts, not one flag:
  //
  //   listens   — the client opens the server->client notification channel at
  //               all (legacy: the standalone GET SSE stream; 2026-07-28:
  //               `subscriptions/listen`).
  //   refetches — after receiving the notification, the client re-issues
  //               `tools/list`.
  //
  // The two are independent. A server can publish the notification on an
  // open `tools/call` response stream, reaching a client whether or not it
  // opened the standalone channel — the 2026-09-29 Cursor and VS Code runs
  // received it that way and re-fetched — so `listens: false, refetches: true`
  // is possible. (Copilot's 2026-08-26 re-fetch, once cited here, came 30 s
  // late and is now recorded as unknown.)
  //
  // Absent -> spec-conforming (listens and refetches), like every knob above.
  toolListChanged?: {
    listens?: boolean;
    refetches?: boolean;
  };
  // Mid-session sign-in knobs (see the "lazy authentication" block above the
  // profile for the shared semantics). Absent is spec-conforming for all four,
  // which for the `_meta` pair means NOT acting: that challenge is not in the
  // MCP spec.
  /**
   * Action on a recognized HTTP `401` during a session. Absent = `"prompt"`
   * (the spec reading, and the reference SDK client).
   */
  unauthorizedChallenge?: AuthChallengeAction;
  /**
   * What a `401` needs before the host treats it as a challenge. Absent =
   * `"any"` (spec: the header is optional, with a well-known fallback).
   * `"bearer-header"` requires `WWW-Authenticate: Bearer` (Claude);
   * `"resource-metadata"` also requires its `resource_metadata` parameter.
   */
  unauthorizedChallengeTrigger?: UnauthorizedChallengeTrigger;
  /**
   * Action on a `200` `isError` tool result carrying
   * `_meta["mcp/www_authenticate"]`. Absent = `"passthrough"`: the `_meta`
   * challenge is not in the MCP spec, so here the absent value is the one
   * that does not act.
   */
  toolResultAuthChallenge?: AuthChallengeAction;
  /**
   * What the `_meta` challenge needs. Absent = `"oauth2-scheme+error-params"`
   * (OpenAI's "both halves" rule — the tool declares an `oauth2`
   * `securitySchemes` entry — plus both `error` and `error_description`).
   */
  toolResultAuthChallengeTrigger?: ToolResultAuthChallengeTrigger;
  initialize?: {
    // Order is semantic. The first entry is sent in
    // `initialize.params.protocolVersion`; all entries form the
    // accept-list. A single-item array pins a reproducible version.
    supportedProtocolVersions?: string[];
    // Stored as the exact `initialize.clientInfo` object the SDK should
    // send. Soft-validated (name & version required when set); everything
    // else passes through verbatim so future spec additions land here
    // without a schema migration.
    clientInfo?: Record<string, unknown>;
  };
  apps?: {
    sandbox?: {
      csp?: {
        mode?: "host-default" | "declared" | "relaxed";
        // Intersection — never adds undeclared domains. Per SEP-1865:
        // host MAY further restrict but MUST NOT loosen.
        restrictTo?: CspDomainSet;
        // Per-directive CSP source-expression overrides. Keys are CSP
        // directive names (script-src, style-src, …); values are token
        // arrays. Stored verbatim — no enum. Inspector-only emission knob.
        cspDirectives?: Record<string, string[]>;
        extensions?: Record<string, unknown>;
      };
      permissions?: {
        mode?: "resource-declared" | "deny-all" | "custom";
        allow?: Record<string, boolean>;
        extensions?: Record<string, unknown>;
      };
      // Whether the browser storage APIs work inside the widget iframe
      // (probe-measured).
      //
      // NOT AN MCP CONCEPT. The MCP Apps spec (2026-01-26) says nothing about
      // storage — its `sandbox` object defines only `permissions` and `csp`.
      // This is an observed consequence of the sandboxed iframe the spec does
      // mandate ("MCP App HTML runs in a sandboxed iframe with no same-origin
      // server"), recorded because widgets that persist state break silently
      // on a host that blocks it. Named `browserStorage`, with the literal
      // browser API identifiers as keys, so nobody reads it as a capability
      // MCP negotiates.
      //
      // Each API is measured separately because a host can block one and not
      // the others (Safari private mode exposes `localStorage` and throws only
      // on write). Absent -> available.
      browserStorage?: {
        localStorage?: boolean;
        sessionStorage?: boolean;
        indexedDB?: boolean;
      };
      // Whether the MCP App's iframe shares the sandbox page's origin
      // (probe-measured). `false`: the App mounts via `srcdoc` without
      // `allow-same-origin`, so its origin is opaque (`"null"`) — storage
      // and cookies throw, and its fetches send `Origin: null`. This holds
      // for every App, `ui.domain` or not. Absent -> same-origin.
      sameOriginAppIframe?: boolean;
      // Extra outer/inner iframe `sandbox=` tokens unioned with the
      // mandatory `allow-scripts allow-same-origin` (`allow-same-origin` is
      // left off the inner iframe when `sameOriginAppIframe` is false).
      // Inspector-only.
      sandboxAttrs?: string[];
      // Extra Permissions Policy entries appended to outer/inner iframe
      // `allow=`. Keys are RAW kebab Permissions Policy tokens
      // (clipboard-write, not clipboardWrite). Spec-permission keys are
      // dropped on canonicalize — those belong in `permissions.allow`.
      allowFeatures?: Record<string, string>;
    };
    // Overrides for the MCP Apps `ui/initialize` response (SEP-1865).
    // Sibling of `apps.sandbox`; distinct from `mcpProfile.initialize`
    // (which targets the base-protocol `initialize`).
    uiInitialize?: {
      // Stored as the exact `hostInfo` object the inspector should emit in
      // `ui/initialize`. Soft-validated (name & version required when set).
      hostInfo?: Record<string, unknown>;
    };
    // Vendor compat-runtime shims the inspector injects into widget HTML.
    // Claude/Cursor/Codex-style hosts leave these off; ChatGPT/Copilot and
    // MCPJam's dev surface enable them. Absent → inspector falls back to the
    // host style preset.
    compatRuntime?: {
      // Inject the OpenAI Apps SDK `window.openai` shim into widget HTML.
      //   undefined → fall back to the host style preset.
      //   true → inject the shim (preset baseline merged with overrides).
      //   false → do NOT inject; `openaiAppsOverrides` ignored.
      openaiApps?: boolean;
      // Sparse per-method overrides applied on top of the host style preset
      // when the shim IS injected. See canonicalizer for validation rules.
      openaiAppsOverrides?: OpenAiAppsCapabilities;
    };
    // Sparse per-dimension override on the SEP-1865 MCP Apps `app.*`
    // spec-bridge matrix. Independent from `compatRuntime`.
    mcpAppsOverrides?: McpAppsCapabilities;
    // OpenAI plugin extensions (sidebar Apps, file viewers, forms, …) this
    // client offers. Absent → the client style's default.
    pluginExtensions?: HostConfigPluginExtensionsV1;
    // Host policy only. Omitted profiles block widget calls to model-only tools.
    blockModelOnlyCalls?: boolean;
    // Budgets for plugin App context. Absent → MCPJam's defaults.
    modelContextPolicy?: HostConfigModelContextPolicyV1;
  };
  // MCPJam host policy keyed by id, never advertised to a server:
  // `com.mcpjam/tasks` (tasks-policy.ts) and `com.mcpjam/events`, the
  // delivery modes the host receives MCP Events by (events-support.ts).
  extensions?: Record<string, unknown>;
};

// Per-method `window.openai.*` surface controlled by
// `mcpProfile.apps.compatRuntime.openaiAppsOverrides`. Sparse — every field
// optional; user overrides only specify fields they're flipping.
export type OpenAiAppsCapabilities = {
  callTool?: boolean;
  sendFollowUpMessage?: boolean;
  setWidgetState?: boolean;
  requestDisplayMode?: "all" | "fullscreen-only" | "none";
  notifyIntrinsicHeight?: boolean;
  openExternal?: boolean;
  setOpenInAppUrl?: boolean;
  requestModal?: boolean;
  uploadFile?: boolean;
  selectFiles?: boolean;
  getFileDownloadUrl?: boolean;
  requestCheckout?: boolean;
  requestClose?: boolean;
};

/**
 * Per-dimension MCP Apps (SEP-1865 `app.*` bridge) surface controlled by
 * `mcpProfile.apps.mcpAppsOverrides`. Sparse: every field is optional and an
 * override merges field by field over the host style's preset.
 * `availableDisplayModes` is the only non-boolean, an array of spec-defined
 * modes with replacement semantics. Independent from the `window.openai`
 * shim matrix: toggling a row here never changes that one.
 *
 * Each row is one of three lever types:
 *   - **advertise**: folded into the `HostCapabilities` blob the host returns
 *     in `ui/initialize` (e.g. `serverResources`, `logging`).
 *   - **emit**: whether the host sends a notification to the View at runtime
 *     (e.g. `toolInputPartial`, `hostContextChanged`).
 *   - **behavior**: how the host interprets resource `_meta.ui.*` or other
 *     inbound data (e.g. `resourcePrefersBorder`).
 *
 * Row meanings:
 *   - `availableDisplayModes`: modes advertised in
 *     `HostContext.availableDisplayModes`. Host side only; the View declares
 *     its own `appCapabilities.availableDisplayModes` in `ui/initialize`.
 *   - `toolInputPartial` / `toolCancelled` / `hostContextChanged` /
 *     `resourceTeardown`: whether the host emits the matching
 *     `ui/notifications/*` (or the `ui/resource-teardown` request).
 *   - `toolInfo`: the `HostContext.toolInfo` field.
 *   - `openLinks` / `serverTools`: advertised like the keys below. Every
 *     built-in preset turns them on, but keeping them in the matrix lets a
 *     legacy `hostCapabilitiesOverride: {}` ("advertise nothing") migrate
 *     without widening the surface, and lets minimal hosts leave them out.
 *   - `serverResources` / `logging` / `updateModelContext` / `message`: the
 *     matching `HostCapabilities` keys. Turning off `logging` also blocks
 *     `app.sendLog()`, since the spec gates `notifications/message` on it.
 *   - `downloadFile`: support for `ui/download-file`. When true the host wires
 *     the handler and advertises `hostCapabilities.downloadFile`.
 *   - `requestTeardown`: the host answers a view-initiated
 *     `ui/notifications/request-teardown` with a graceful
 *     `ui/resource-teardown` before unmounting. SEP-1865 doesn't gate that
 *     notification; the row keeps each preset honest about it.
 *   - `sandboxPermissions` / `cspFrameDomains` / `cspBaseUriDomains`: whether
 *     the host honors the matching resource `_meta.ui` sandbox sub-fields
 *     when it composes the iframe sandbox.
 *   - `resourcePrefersBorder`: whether the host honors
 *     `_meta.ui.prefersBorder` when it draws the iframe chrome.
 */
export type McpAppsCapabilities = {
  availableDisplayModes?: ("inline" | "fullscreen" | "pip")[];
  toolInputPartial?: boolean;
  toolCancelled?: boolean;
  hostContextChanged?: boolean;
  resourceTeardown?: boolean;
  toolInfo?: boolean;
  openLinks?: boolean;
  serverTools?: boolean;
  serverResources?: boolean;
  /** Allow widget resources/list. Older profiles follow the resource read capability. */
  serverResourcesList?: boolean;
  logging?: boolean;
  updateModelContext?: boolean;
  /** Pass accepted widget context to the model. Omit for legacy delivery
   * behavior or when the catalog has no contextDelivery.delivered result. */
  contextDelivery?: boolean;
  message?: boolean;
  /** Content types advertised in hostCapabilities.message. */
  messageContent?: {
    text?: boolean;
    image?: boolean;
    audio?: boolean;
    resource?: boolean;
    resourceLink?: boolean;
  };
  sandboxPermissions?: boolean;
  cspFrameDomains?: boolean;
  cspBaseUriDomains?: boolean;
  cspConnectDomains?: {
    fetch?: boolean;
    xhr?: boolean;
    websocket?: boolean;
  };
  cspResourceDomains?: {
    script?: boolean;
    stylesheet?: boolean;
    image?: boolean;
    font?: boolean;
    media?: boolean;
  };
  resourceCacheTtl?: boolean;
  // Whether the host forwards the `structuredContent` half of a tool result
  // to the widget when the widget itself calls a tool (probe-measured; MCP
  // spec "Tool Result" -> "Structured Content" under server/tools). A tool
  // result has two halves - `content` blocks and `structuredContent` - and
  // some hosts strip the JSON half on the way back (Cursor 3.4 does), so a
  // widget reading it silently breaks. Absent -> forwarded (spec-conforming).
  toolResult?: {
    structuredContent?: boolean;
    // Which `ContentBlock` kinds survive the host->widget relay, per the MCP
    // spec "Tool Result" section under server/tools. Each kind names the
    // revision it arrived in: `text`/`image`/`resource` since 2024-11-05,
    // `audio` since 2025-03-26, `resource_link` since 2025-06-18.
    //
    // THIRD AXIS - do not merge with the two that already exist:
    //   `modelVisibleMcpToolResults`   - what the MODEL sees
    //   `mcpToolResultImageRendering`  - what mcpjam's own chat UI renders
    //   this field                     - what a WIDGET receives when it calls
    //                                    a tool itself
    // Absent -> relayed (spec-conforming).
    content?: {
      text?: boolean;
      image?: boolean;
      audio?: boolean;
      resource?: boolean;
      resourceLink?: boolean;
    };
  };
  resourcePrefersBorder?: boolean;
  downloadFile?: boolean;
  requestTeardown?: boolean;
  /**
   * Whether the host sends `hostContext.safeAreaInsets` at all. SEP-1865
   * makes the key optional and hosts split cleanly: Claude reports a real
   * 12px inset on every edge, while Slackbot, Cursor, VS Code, Codex and
   * Le Chat omit it, so a widget reading `insets.top` gets `undefined`
   * rather than a zero.
   *
   * About the DECLARATION, not the value — a host reporting `{0,0,0,0}` is
   * `true` here, because it answered.
   */
  safeAreaInsets?: boolean;
  // Host policy for `ui/request-display-mode` originating from the widget.
  //   "accept": grant the requested mode
  //   "user-initiated-only": grant only after the user moved off `inline`
  //   "decline": always return the current mode
  widgetDisplayModeRequests?: "accept" | "user-initiated-only" | "decline";
};

// ── OAuth profile (HP-1 / HP-3) ───────────────────────────────────────
//
// Versioned envelope for per-host OAuth handshake knobs — how a given real
// client behaves during the OAuth dance, so emulators can replay it (HP-43)
// and the capability matrix can report it.
//
// EVERY field is an evidence envelope, never a bare value. This is a
// deliberate reaction to HP-17: a partner supplied nine cross-client OAuth
// claims and four did not survive verification, because the matrix had no way
// to distinguish "we observed this" from "someone said this". Here a value
// cannot be recorded without a citation and a capture date, and a field you
// could not confirm is representable ONLY as `unverifiable` — which carries
// no value at all (see `OAuthProfileEvidence`). Unverified lore is therefore
// unrepresentable rather than merely discouraged.

export const OAUTH_PROFILE_EVIDENCE_STATUSES = [
  "verified",
  "refuted",
  "unverifiable",
] as const;

/**
 * Verification state of a single profile field.
 *   `verified`     — read in first-party source or official docs.
 *   `refuted`      — positive evidence the claim is FALSE. Carries the true
 *                    value, so a refutation is durable and can't be
 *                    re-proposed later (HP-45 "keep refuted lore out").
 *   `unverifiable` — could not be confirmed. Carries a reason, never a value.
 */
export type OAuthProfileEvidenceStatus =
  (typeof OAUTH_PROFILE_EVIDENCE_STATUSES)[number];

/**
 * A profile field plus the evidence behind it.
 *
 * The union is the load-bearing part: `value` exists on the verified/refuted
 * arm ONLY. There is no way to spell "I think it's X but I couldn't check" —
 * that input is a type error in TS and a canonicalizer throw for untyped JS
 * callers. Downstream consumers (HP-43 emulator enforcement) can therefore
 * treat "has a value" as "is evidence-backed" without a second check.
 */
export type OAuthProfileEvidence<T> =
  | {
      status: "verified" | "refuted";
      value: T;
      /** Citation: an absolute URL, or `repo/path.ts:123`. Non-empty. */
      source: string;
      /** ISO calendar date (`YYYY-MM-DD`) the evidence was captured. */
      capturedAt: string;
    }
  | {
      status: "unverifiable";
      /** Why it could not be confirmed (e.g. "closed-source client"). */
      reason: string;
      /** Optional: when the attempt was made, for staleness tracking. */
      capturedAt?: string;
    };

export const OAUTH_AUTH_MODELS = [
  "oauth2-dcr",
  "oauth2-cimd",
  "oauth2-preregistered",
  "api-key",
  "none",
] as const;

/**
 * One way a client can authenticate to an MCP server.
 *
 * `oauth2-cimd` (Client ID Metadata Documents) is kept distinct from
 * `oauth2-dcr`: both obtain a client identity, but DCR self-asserts metadata
 * to a `registration_endpoint` (RFC 7591) while CIMD anchors identity to a
 * fetchable URL. A server that supports one does not necessarily support the
 * other, so collapsing them would lose the distinction the emulator needs.
 */
export type OAuthAuthModel = (typeof OAUTH_AUTH_MODELS)[number];

/**
 * An MCP authorization-spec revision, as its `YYYY-MM-DD` stamp.
 *
 * Deliberately NOT `McpProtocolVersion`. That enum is the set of revisions
 * *this inspector speaks*, which is a different set from the revisions a
 * third-party client implements: Cline's bundled SDK supports `2024-11-05`
 * and `2024-10-07`, and `rmcp` pins `2024-11-05` on OAuth discovery — none of
 * which are members. Reusing the enum silently made real, sourced findings
 * unrecordable. Validated by FORMAT (a real calendar date), not membership,
 * so a client on an older or newer revision than we support is still
 * expressible.
 */
export type OAuthSpecRevision = string;

/**
 * What we actually know about a client's OAuth spec revision.
 *
 * Two arms, because the evidence comes in two genuinely different strengths
 * and collapsing them would overstate the weaker one:
 *
 *   `constant`   — a literal revision string exists in the client's source.
 *                  `revisions` is the EXACT set it implements (clients are
 *                  often multi-revision: MCPJam ships four state machines).
 *   `behavioral` — no revision constant exists anywhere in the client (this
 *                  is the real state of VS Code), so the revision is inferred
 *                  from observed OAuth shape — e.g. an RFC 9728 PRM ladder
 *                  implies 2025-06-18 or later. `minimumRevision` is a FLOOR,
 *                  NOT an exact value.
 *
 * Keeping the floor distinct from the exact set is what lets a behavioral
 * finding be recorded as `verified` honestly: the verified claim is "at least
 * this revision", not "exactly this revision".
 */
export type OAuthSpecVersionClaim =
  | { basis: "constant"; revisions: OAuthSpecRevision[] }
  | { basis: "behavioral"; minimumRevision: OAuthSpecRevision };

/**
 * Whether the client hardcodes `MCP-Protocol-Version` or negotiates it.
 * Discriminated so "pinned" cannot be recorded without the pinned value.
 */
export type OAuthProtocolVersionPinning =
  { mode: "pinned"; version: OAuthSpecRevision } | { mode: "negotiated" };

/**
 * The exact identity a client asserts at Dynamic Client Registration.
 *
 * Per RFC 7591 this metadata is self-asserted and therefore attacker
 * controllable, so it is NOT a sound input to server authorization policy —
 * but servers in the wild DO gate on `clientName`, so emulators must replay
 * these strings byte-exactly to reproduce real-world behavior. Recorded as
 * observation, not endorsement.
 */
export type OAuthDcrIdentity = {
  clientName?: string;
  redirectUris?: string[];
  userAgent?: string;
};

/**
 * Per-host OAuth handshake profile. Every field optional and absent-by-default
 * so a host that has not been investigated yet hashes byte-identically to a
 * pre-feature row.
 */
export type HostConfigOAuthProfileV1 = {
  profileVersion: 1;
  /** RFC 8707: does the client send `resource` on /authorize + /token? */
  sendsResourceIndicator?: OAuthProfileEvidence<boolean>;
  /**
   * Which MCP authorization spec revision(s) the client's OAuth layer
   * implements. Drives the discovery ladder — notably, clients on
   * `2025-03-26` assume same-origin AS endpoints. Modeled as the spec
   * revision, NOT as a standalone "same-origin" quirk flag, so the behavior
   * is derived from one fact instead of duplicated across two fields that can
   * disagree.
   *
   * This is the OAUTH layer only. The MCP layer's version lives in
   * `protocolVersionPinning`, and the two genuinely disagree in the wild —
   * Goose runs a PRM-era OAuth ladder while hard-pinning 2025-03-26 on MCP.
   */
  oauthSpecVersion?: OAuthProfileEvidence<OAuthSpecVersionClaim>;
  protocolVersionPinning?: OAuthProfileEvidence<OAuthProtocolVersionPinning>;
  dcrIdentity?: OAuthProfileEvidence<OAuthDcrIdentity>;
  /**
   * Every auth model the client supports, **in preference order** — the first
   * entry is what it reaches for first.
   *
   * A list rather than a single value because real clients are almost never
   * single-mode: Claude advertises six paths, Slack four, and both Codex and
   * Goose try static headers/bearer BEFORE falling back to OAuth on a 401.
   * Recording only a primary mode would discard the fallbacks an emulator has
   * to reproduce, and recording an unordered set would discard the precedence.
   *
   * Order is therefore semantic and is preserved verbatim — NOT sorted (same
   * convention as `mcpProfile.initialize.supportedProtocolVersions`).
   * Duplicates are rejected rather than deduped, since a repeated entry means
   * the caller's precedence list is ambiguous.
   *
   * `none` is the one entry that is not a mechanism but the absence of one —
   * it is how "this client has no auth" is spelled (see `oauthProfile` on
   * `HostConfigInputV2`). It is therefore rejected unless it is the SOLE
   * entry: `["none", "oauth2-dcr"]` claims the client both does and does not
   * authenticate, which is not a preference an emulator can honor.
   */
  authModel?: OAuthProfileEvidence<OAuthAuthModel[]>;
  extensions?: Record<string, unknown>;
};

export const OAUTH_SCOPE_REQUEST_MODES = [
  "omit",
  "fixed",
  "challenge",
  "all-supported",
] as const;

export type OAuthScopeRequestMode = (typeof OAUTH_SCOPE_REQUEST_MODES)[number];

/**
 * How a client populates the `scope` parameter on the authorization request.
 *
 *   `omit`          — never sends `scope`.
 *   `fixed`         — always sends the same captured scope list. Discriminated
 *                     so "fixed" cannot be recorded without the scopes (same
 *                     convention as `OAuthProtocolVersionPinning`). Order is
 *                     the captured wire order — preserved verbatim, duplicates
 *                     rejected — because the emulator replays the scope string
 *                     byte-exactly.
 *   `challenge`     — echoes the scopes from the `WWW-Authenticate` challenge.
 *   `all-supported` — sends the AS metadata's `scopes_supported`.
 */
export type OAuthScopeRequest =
  | { mode: "omit" }
  | { mode: "fixed"; scopes: string[] }
  | { mode: "challenge" }
  | { mode: "all-supported" };

export const OAUTH_TOKEN_ENDPOINT_AUTH_METHODS = [
  "none",
  "client_secret_basic",
  "client_secret_post",
] as const;

/**
 * RFC 7591 `token_endpoint_auth_method` a client asserts at registration and
 * honors at the token endpoint. Closed set — a future method must be added
 * here deliberately, not smuggled in as a free string.
 */
export type OAuthTokenEndpointAuthMethod =
  (typeof OAUTH_TOKEN_ENDPOINT_AUTH_METHODS)[number];

/**
 * Per-host OAuth handshake profile, version 2 (HP-43 emulator inputs).
 *
 * V2 exists alongside V1 — V1 canonicalization is FROZEN and V1 rows are
 * never rewritten, so every existing content-addressed hash stays valid. A
 * profile opts into V2 by writing `profileVersion: 2`; absent fields are
 * omitted from the canonical JSON exactly like V1 (never null/default-filled).
 *
 * Differences from V1, both in service of byte-exact wire replay:
 *   - two new evidence-backed fields: `scopeRequest` and
 *     `tokenEndpointAuthMethod`;
 *   - `dcrIdentity.redirectUris` preserves the CAPTURED order and rejects
 *     duplicates, where V1 deduped + sorted. The registration body the
 *     emulator sends must match what the real client sent, and that includes
 *     array order.
 *   - `dcrIdentity.clientName` is stored verbatim, where V1 trimmed —
 *     surrounding whitespace in a capture is part of the string a server may
 *     gate on. Empty/whitespace-only is still rejected as a missing capture.
 */
export type HostConfigOAuthProfileV2 = {
  profileVersion: 2;
  sendsResourceIndicator?: OAuthProfileEvidence<boolean>;
  oauthSpecVersion?: OAuthProfileEvidence<OAuthSpecVersionClaim>;
  protocolVersionPinning?: OAuthProfileEvidence<OAuthProtocolVersionPinning>;
  dcrIdentity?: OAuthProfileEvidence<OAuthDcrIdentity>;
  authModel?: OAuthProfileEvidence<OAuthAuthModel[]>;
  scopeRequest?: OAuthProfileEvidence<OAuthScopeRequest>;
  tokenEndpointAuthMethod?: OAuthProfileEvidence<OAuthTokenEndpointAuthMethod>;
  extensions?: Record<string, unknown>;
};

/** Either profile version. V1 rows stay V1 — there is no auto-upgrade. */
export type HostConfigOAuthProfile =
  HostConfigOAuthProfileV1 | HostConfigOAuthProfileV2;

// Personal cloud workstation attached to a host: one machine per
// (project, user), surfaced through computer-backed built-in tools (e.g.
// `bash` in `builtInToolIds`) and the web terminal. `computer` is the
// RESOURCE attachment only — which capabilities the model gets on it is
// expressed in `builtInToolIds`, the same list every other built-in tool
// uses (docs/project-computers.md in mcpjam-backend). The hash describes
// intent, not environment: two hosts with the same `computer` value hash
// identically even though each member resolves their own machine.
//
// `kind` is a closed union. `"personal"` is the only kind an AUTHOR can write
// (see `HostComputerInput` / `HostInit.computer` in public-types.ts, both
// narrowed to it). `"ephemeral"` is RUNTIME-MINTED: the platform stamps it at
// a snapshot boundary for a per-run box (an eval run boots one box per
// iteration from the run's frozen environment image). The image never rides
// this field — it comes from the run's frozen environment pin — and the minting
// site emits no `workdir`, because provisioning supplies the box's working
// directory. Naming a personal workdir on a per-run box would name a path on
// the author's own machine.
//
// That last rule is enforced where the kind is MINTED (the backend's
// `toEvalComputer`, which returns `{ kind: 'ephemeral' }` and nothing else),
// not here and not in the canonicalizer. This shape stays kind-agnostic on
// purpose: it is a content-addressing type, and folding a cross-field rule into
// it would mean a value that round-trips differently depending on a sibling
// field. Since no writer can produce an ephemeral computer with a `workdir`,
// there is nothing for such a rule to catch.
export type HostConfigComputerKind = "personal" | "ephemeral";

export type HostConfigComputer = {
  kind: HostConfigComputerKind;
  // Optional initial working directory for shell/terminal sessions. Trimmed
  // during canonicalization; empty-after-trim collapses to absent.
  workdir?: string;
};

// Input-side shape: accepts the legacy `toolset` key from the original MVP
// shape (`{ kind, toolset: "bash" }`) and DROPS it during canonicalization —
// capability naming moved to `builtInToolIds`. Remove once no caller sends
// it (it never shipped in a UI, so this is belt-and-suspenders for old
// programmatic callers).
export type HostConfigComputerInput = {
  // INTERNAL input type — carries the full canonical kind union so a platform
  // snapshot boundary can hand `{ kind: "ephemeral" }` to the canonicalizer.
  // The PUBLIC authoring alias (`HostComputerInput`) stays personal-only.
  kind: HostConfigComputerKind;
  toolset?: "bash";
  workdir?: string;
};

/**
 * Skill selection policy for a host (OpenAI plugin import, PR SDK-2).
 * Controls which project skills a selection-aware runtime advertises.
 * Plugin-imported skills are ordinary materialized skill rows and are
 * selectable by id here exactly like any standalone skill — the UI groups
 * them by plugin provenance, but there is no separate selection channel.
 *
 * Input-side union:
 *   - absent (`undefined`)          → legacy all-visible behavior.
 *   - `{ mode: "all-visible" }`     → explicit spelling of the same behavior;
 *                                     canonicalized to ABSENT (see
 *                                     `canonicalizeSkillSelection`).
 *   - `{ mode: "explicit", skillIds }` → only the listed skills;
 *                                     `skillIds: []` means "explicitly none"
 *                                     and hashes distinctly from absent.
 */
export type HostConfigSkillSelection =
  { mode: "all-visible" } | { mode: "explicit"; skillIds: string[] };

/**
 * Canonical-side skill selection. Only the explicit variant survives
 * canonicalization — `{ mode: "all-visible" }` collapses to absent so one
 * runtime behavior has exactly one content-addressed identity.
 */
export type CanonicalHostConfigSkillSelection = {
  mode: "explicit";
  skillIds: string[];
};

export type McpToolResultBlobVisibility = {
  enabled?: boolean;
  image?: boolean;
  audio?: boolean;
  document?: boolean;
  video?: boolean;
  otherBinary?: boolean;
};

/**
 * Which of a tool result's two representations the emulated client shows its
 * model. The MCP spec leaves this to each client, so each catalog row records
 * what the real client was measured to do.
 *
 * - `fallback`: the content blocks; structuredContent only when content has no
 *   blocks (Claude Desktop).
 * - `preferred`: structuredContent when present, otherwise the content blocks
 *   (Claude Code, Codex CLI).
 * - `both`: the content blocks, then structuredContent (ChatGPT's docs).
 *
 * Any value also keeps result and block `_meta` out of the model's input.
 * Unset keeps the projection every host had before the setting existed.
 */
export type ModelVisibleStructuredContent = "fallback" | "preferred" | "both";

export type ModelVisibleMcpToolResults = {
  structuredContent?: ModelVisibleStructuredContent;
  directContent?: {
    text?: boolean;
    image?: boolean;
    audio?: boolean;
  };
  embeddedResources?: {
    text?: boolean;
    blob?: McpToolResultBlobVisibility;
  };
  linkedResources?: {
    text?: boolean;
    blob?: McpToolResultBlobVisibility;
  };
};

/**
 * What an unattended run's browser tools may do.
 *
 * `allow_all` — every browser verb, unrestricted.
 * `read_only` — only the verbs that LOOK; the run cannot click or type.
 * `allowlist` — only what the allowlists name, and at least one must be
 *   non-empty (an allowlist that names nothing would mean "everything", which
 *   is the opposite of what an allowlist says).
 *
 * `originAllowlist` bounds which origins the run may be ON — checked against
 * the page the browser actually landed on, not just the URL it was asked for.
 * `toolAllowlist` names individual tools (and page-tool names) it may call.
 */
export type HostConfigBrowserToolPolicyMode =
  "allow_all" | "read_only" | "allowlist";

export type HostConfigBrowserToolPolicy = {
  mode: HostConfigBrowserToolPolicyMode;
  originAllowlist?: ReadonlyArray<string>;
  toolAllowlist?: ReadonlyArray<string>;
};

export type CanonicalHostConfigBrowserToolPolicy = {
  mode: HostConfigBrowserToolPolicyMode;
  originAllowlist?: Array<string>;
  toolAllowlist?: Array<string>;
};

export type HostConfigInputV2 = {
  hostStyle: HostConfigStyle;
  modelId: string;
  // Saved model selection (credential source, connection, settings, fallback)
  // beside the canonical `modelId`, which stays required. When present its
  // `modelId` must equal `modelId` — disagreement is a validation error, not a
  // precedence rule. Optional + omitted when absent so pre-feature rows hash
  // byte-identically. Never carries a secret (unknown keys are rejected).
  modelSelection?: ModelSelection;
  systemPrompt: string;
  systemPromptDefault?: SystemPromptDefault;
  temperature: number;
  requireToolApproval: boolean;
  /** Refuse execution unless native discovery is qualified for this route. */
  requireNativeToolDiscovery?: boolean;
  // Host-level opt-in for progressive MCP tool discovery. Optional + defaults
  // to undefined ("off") so pre-feature rows hash byte-identically.
  // JSON.stringify drops undefined, so `undefined` and `false` hash distinctly
  // only when the value is explicitly written.
  progressiveToolDiscovery?: boolean;
  // Host-level switch for SEP-1865 `_meta.ui.visibility` filtering. `true` →
  // hide tools whose visibility doesn't include "model" (spec default).
  // `false` → show every tool (faithful to hosts that don't implement
  // SEP-1865). `undefined` → "use the spec default" (filter).
  respectToolVisibility?: boolean;
  runUnloadedToolCalls?: boolean;
  // Personal computer opt-in (resource only; capabilities ride
  // `builtInToolIds`). Optional + absent ⇒ no computer, hashing
  // byte-identically to pre-feature rows (the `progressiveToolDiscovery`
  // policy). `null` is accepted so the host editor can clear the field; the
  // canonicalizer collapses it to undefined so "cleared" and "never set"
  // hash identically. Legacy `toolset` input is accepted and dropped.
  computer?: HostConfigComputerInput | null;
  // Which real agent harness runs the turn. Absent ⇒ emulated loop;
  // `"claude-code"` runs the real Claude Code runtime. Optional + near
  // pass-through (like progressiveToolDiscovery) so absent hashes
  // byte-identically to pre-feature rows. Emulated has exactly one canonical
  // form (the key absent), so all emulated hosts dedupe together. The
  // canonicalizer rejects any value other than the known harness ids.
  harness?: Harness;
  /** Run a vendor harness while preserving this host's MCPJam client. */
  agentLoop?: Harness;
  // Optional during the rollout of project-scoped server config: named hosts
  // pass `undefined` (server set lives on `projects.serverIds`); scenario/eval
  // forks still pass real arrays. Normalized to `[]` BEFORE hashing so the
  // canonical / hash output is byte-identical to the old "explicit empty
  // array" case.
  serverIds?: Array<ServerId>;
  optionalServerIds?: Array<ServerId>;
  // Catalog ids of host-managed built-in tools (e.g. "web_search") attached to
  // this host config — a peer dimension to serverIds. The SDK treats these as
  // OPAQUE strings: it validates wire shape (array of non-empty strings, then
  // dedupe + sort) but does NOT check them against any enum or catalog.
  // Existence / org-scope is enforced by the backend against the `builtInTools`
  // table. undefined OR [] → omitted from the canonical hash so pre-feature
  // rows stay byte-identical; a populated set dedupes + sorts before hashing.
  builtInToolIds?: ReadonlyArray<string>;
  // What an UNATTENDED run's `browser` built-in tool may do. An eval, swarm or
  // journey has nobody to approve a click, so approval — the mechanism every
  // interactive surface relies on — does not exist there; this policy is the
  // substitute, stated before the run starts. Absent ⇒ the run advertises no
  // browser tools at all (fail-closed), which is why absence must keep hashing
  // byte-identically to a pre-feature row.
  //
  // It is part of the CONTENT HASH because it is part of what the config
  // means: two hosts that differ only in what their browser may reach are two
  // different hosts, and a canonicalizer that dropped the field would let an
  // edit to it dedupe into — or be frozen against — the old identity.
  browserToolPolicy?: HostConfigBrowserToolPolicy;
  // Skill selection policy. Absent → legacy all-visible behavior.
  // `{ mode: "all-visible" }` is the explicit spelling of the same behavior
  // and canonicalizes to absent; `{ mode: "explicit", skillIds }` (including
  // an EMPTY skillIds — "explicitly no skills") is preserved and hashes
  // distinctly from absent. Absence is semantic here. Hosts do NOT carry
  // plugin-specific fields: plugin component servers attach via `serverIds`
  // and plugin skills are selectable here by their materialized skill id.
  skillSelection?: HostConfigSkillSelection;
  // Host/client policy for how MCP tool-result content/resources become
  // model-visible. Optional so absent rows keep their historical hash and
  // runtime defaults can treat the currently implemented image leaves as
  // enabled.
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
  // Host/client policy for human-facing rendering of MCP tool-result images.
  // Optional so absent rows keep their historical hash and runtime defaults
  // can treat "unset" as inline rendering.
  mcpToolResultImageRendering?: McpToolResultImageRendering;
  connectionDefaults: HostConfigConnectionDefaults;
  clientCapabilities: Record<string, unknown>;
  hostContext: Record<string, unknown>;
  // Optional user override of the MCP Apps `hostCapabilities` blob advertised
  // in ui/initialize. undefined → use preset; `{}` → explicit empty (hashes
  // distinctly).
  hostCapabilitiesOverride?: Record<string, unknown>;
  // User override of the chat-UI surface. Same undefined-vs-{} semantics.
  chatUiOverride?: Record<string, unknown>;
  // Versioned envelope for host-level MCP state. Optional; absent means "use
  // SDK defaults / no host-level sandbox override."
  mcpProfile?: HostConfigMcpProfileV1;
  // Versioned envelope for per-host OAuth handshake behavior. Optional; absent
  // means "this host's OAuth behavior has not been investigated yet" — which
  // is distinct from "it has no OAuth", spelled `authModel: { value: ["none"] }`
  // — which, being a claim about the whole client, must be the list's sole entry.
  oauthProfile?: HostConfigOAuthProfile;
  // Per-server connection overrides scoped to this host config. Keys are
  // server IDs. Included in the canonical hash.
  serverConnectionOverrides?: Record<
    string,
    {
      headersOverride?: Record<string, string>;
      requestTimeoutOverride?: number;
      mcpProtocolVersionOverride?: McpProtocolVersion;
    }
  >;
};

/**
 * Every top-level key a host-config WRITE accepts. Portable
 * **persistence-contract source of truth**, like `HARNESS_IDS`: the backend's
 * hand-mirrored `hostConfigInputV2Validator` is a strict `v.object` over
 * exactly these fields, and the inspector's v1 client routes check a
 * caller-supplied config against this list before the write leaves Node.
 *
 * That pre-check is why the list is exported at all. Convex rejects an unknown
 * field at the CALL boundary, before the handler runs, and production Convex
 * redacts the resulting `ArgumentValidationError` to a bare "Server Error" — so
 * without a check on this side the caller is told only that the write failed,
 * never which field failed it.
 */
export const HOST_CONFIG_INPUT_V2_WIRE_KEYS = [
  "builtInToolIds",
  "chatUiOverride",
  "clientCapabilities",
  "computer",
  "connectionDefaults",
  "harness",
  "hostCapabilitiesOverride",
  "hostContext",
  "hostStyle",
  "mcpProfile",
  "mcpToolResultImageRendering",
  "modelId",
  "modelVisibleMcpToolResults",
  "optionalServerIds",
  "progressiveToolDiscovery",
  "requireToolApproval",
  "respectToolVisibility",
  "serverConnectionOverrides",
  "serverIds",
  "skillSelection",
  "systemPrompt",
  "temperature",
] as const;

type HostConfigInputV2WireKey = (typeof HOST_CONFIG_INPUT_V2_WIRE_KEYS)[number];

/**
 * Fields this type declares that no write accepts yet. `oauthProfile` is
 * canonicalized but has no backend validator or column, so a config carrying it
 * fails closed. Naming it keeps the guard below honest rather than letting the
 * gap read as an oversight; closing it means moving the key into the wire list.
 */
type HostConfigKeyNotOnTheWire = "oauthProfile";

// Every way the three lists can disagree, each a real bug:
//   1. a field on the type that is neither on the wire nor a declared gap — the
//      write boundary would reject it on a VALID config;
//   2. a wire key that is not on the type — nothing validates it;
//   3. a declared gap whose field no longer exists — stale bookkeeping;
//   4. a declared gap that IS on the wire — the gap closed and the note lies.
// (3) and (4) are why the gap is not just a comment: closing `oauthProfile`
// means moving one key between two lists, and a half-done move must not compile.
type HostConfigWireKeyDrift =
  | Exclude<
      keyof HostConfigInputV2,
      HostConfigInputV2WireKey | HostConfigKeyNotOnTheWire
    >
  | Exclude<HostConfigInputV2WireKey, keyof HostConfigInputV2>
  | Exclude<HostConfigKeyNotOnTheWire, keyof HostConfigInputV2>
  | Extract<HostConfigKeyNotOnTheWire, HostConfigInputV2WireKey>;

const _wireKeysMatchTheType: [HostConfigWireKeyDrift] extends [never]
  ? true
  : [
      "HOST_CONFIG_INPUT_V2_WIRE_KEYS is out of sync with HostConfigInputV2",
      HostConfigWireKeyDrift,
    ] = true;
void _wireKeysMatchTheType;

export type CanonicalHostConfigV2 = {
  schemaVersion: typeof HOST_CONFIG_SCHEMA_VERSION_V2;
  hostStyle: HostConfigStyle;
  modelId: string;
  // Mirrors HostConfigInputV2.modelSelection, validated and rebuilt with a
  // fixed key order. Omitted when absent so pre-feature rows hash
  // byte-identically.
  modelSelection?: ModelSelection;
  systemPrompt: string;
  systemPromptDefault?: SystemPromptDefault;
  temperature: number;
  requireToolApproval: boolean;
  requireNativeToolDiscovery?: boolean;
  // Mirrors HostConfigInputV2.progressiveToolDiscovery. Optional so absent
  // rows hash byte-identically to pre-feature rows.
  progressiveToolDiscovery?: boolean;
  // Mirrors HostConfigInputV2.respectToolVisibility. Same undefined-vs-set
  // policy.
  respectToolVisibility?: boolean;
  runUnloadedToolCalls?: boolean;
  // Mirrors HostConfigInputV2.computer with input `null` collapsed to
  // undefined, so the canonical JSON for "no computer" is byte-identical to
  // pre-feature rows.
  computer?: HostConfigComputer;
  // Mirrors HostConfigInputV2.harness (validated pass-through). Optional so
  // absent rows hash byte-identically to pre-feature rows.
  harness?: Harness;
  /** Run a vendor harness while preserving this host's MCPJam client. */
  agentLoop?: Harness;
  serverIds: Array<ServerId>;
  optionalServerIds: Array<ServerId>;
  // Mirrors HostConfigInputV2.builtInToolIds. Optional + omitted when absent or
  // empty so pre-feature rows hash byte-identically; deduped + sorted when set.
  builtInToolIds?: Array<string>;
  // Mirrors HostConfigInputV2.browserToolPolicy. Optional + omitted when absent
  // so pre-feature rows hash byte-identically. The two allowlists are deduped
  // and sorted (they are sets, not sequences) and entries are trimmed, so the
  // same policy written two ways has one content-addressed identity.
  browserToolPolicy?: CanonicalHostConfigBrowserToolPolicy;
  // Mirrors HostConfigInputV2.skillSelection. Only the explicit variant
  // survives canonicalization (`all-visible` collapses to absent so one
  // behavior has one content-addressed identity); explicit-empty
  // (`skillIds: []`) is preserved and hashes distinctly from absent.
  skillSelection?: CanonicalHostConfigSkillSelection;
  // Mirrors HostConfigInputV2.modelVisibleMcpToolResults. Optional so absent
  // rows hash byte-identically; explicit true/false leaves are real snapshots.
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
  mcpToolResultImageRendering?: McpToolResultImageRendering;
  connectionDefaults: HostConfigConnectionDefaults;
  clientCapabilities: Record<string, unknown>;
  hostContext: Record<string, unknown>;
  // Mirrors HostConfigInputV2.hostCapabilitiesOverride. Optional so
  // `undefined` (use preset) and `{}` (explicit empty) hash distinctly.
  hostCapabilitiesOverride?: Record<string, unknown>;
  chatUiOverride?: Record<string, unknown>;
  mcpProfile?: HostConfigMcpProfileV1;
  // Mirrors HostConfigInputV2.oauthProfile. Optional + omitted when absent so
  // every pre-feature row hashes byte-identically. Whichever profileVersion
  // came in is what comes out — canonicalization never upgrades V1 to V2.
  oauthProfile?: HostConfigOAuthProfile;
  serverConnectionOverrides?: Record<
    string,
    {
      headersOverride?: Record<string, string>;
      requestTimeoutOverride?: number;
      mcpProtocolVersionOverride?: McpProtocolVersion;
    }
  >;
};

/** Saved automatic eligibility and the source of the applied text. */
export type SystemPromptDefault = {
  source?: {
    catalogEntryId: string;
    revision: string;
    sourceUrl: string;
    publisher?: string;
  };
};

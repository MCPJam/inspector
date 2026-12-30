import { extractHostExecutionPolicy } from "./host-policy.js";

/**
 * The MCP connection facts a host advertises — what to send in the `initialize`
 * handshake (`clientInfo`, `clientCapabilities`, protocol version) and whether
 * the host filters app-only tools from its model's view.
 *
 * Lets a non-browser surface (CLI, MCP server, API) connect to an MCP server
 * "as a host" using the same facts the playground does. The wire fields map
 * directly onto `MCPServerConfig` (`clientInfo` / `clientCapabilities` /
 * `supportedProtocolVersions` / `mcpProtocolVersion` /
 * `mirrorToolParamHeaders`); `respectToolVisibility`
 * drives `applyVisibilityPolicyAndCountSignals` on a tool list.
 */
export interface HostConnectionProfile {
  clientInfo?: { name?: string; version?: string } & Record<string, unknown>;
  clientCapabilities?: Record<string, unknown>;
  supportedProtocolVersions?: string[];
  mcpProtocolVersion?: string;
  /** `mcpProfile.versionNegotiation`, read only while the profile sets no
   * `mcpProtocolVersion`. Maps onto `MCPServerConfig.versionNegotiation`. */
  versionNegotiation?: "legacy-first";
  /**
   * SEP-2243 `Mcp-Param-*` mirroring, already reduced to the wire-layer
   * boolean `MCPServerConfig.mirrorToolParamHeaders` takes: `undefined` =
   * mirror (the spec-conforming default), `false` = the host asked to
   * simulate a client that never sends them. Only ever `false` or absent —
   * `"mirror"` collapses to absent so the wire config stays untouched.
   */
  mirrorToolParamHeaders?: boolean;
  /**
   * Client-conformance knobs, reduced to their wire shape: only the
   * NON-default value survives (the full-behavior literal and an absent
   * field are the same instruction, and an unknown future literal fails
   * closed into the full behavior).
   *
   * `true` = treat page one of paginated lists as the complete result. Maps
   * onto `MCPServerConfig.firstPageOnly`, which the client manager enforces
   * with a transport wrapper.
   */
  firstPageOnly?: true;
  /**
   * `false` = the client does not drive MRTR `input_required` rounds.
   * Enforcement lands in a follow-up PR; carrying the reduction here keeps
   * the profile → wire mapping in one place.
   */
  supportsMrtr?: false;
  /**
   * Per-era cancellation, forwarded verbatim rather than reduced to one flag:
   * the era is only known after the connection negotiates, which on an
   * unpinned host has not happened yet. Maps onto
   * `MCPServerConfig.toolCallCancellation`, where the manager picks the leaf
   * for the era actually negotiated.
   */
  toolCallCancellation?: { legacy?: boolean; modern?: boolean };
  /**
   * `true` = the client never opens the server→client notification channel
   * (legacy: the standalone GET SSE stream; 2026-07-28:
   * `subscriptions/listen`). ChatGPT measures this way — prober saw it never
   * open one — so a host emulating ChatGPT must not either.
   */
  suppressListenChannel?: true;
  /**
   * `true` = the client ignores `notifications/tools/list_changed` instead of
   * acting on it. Only meaningful when the channel is open, since nothing can
   * arrive otherwise.
   */
  dropToolListChanged?: true;
  /** undefined = spec default (filter app-only tools); false = host opts out. */
  respectToolVisibility: boolean | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Derive a {@link HostConnectionProfile} from a **seeded host config** — the
 * internal `mcpProfile` shape that `seedHostTemplate(id)` returns. Pure read, no
 * I/O. `clientInfo` + `supportedProtocolVersions` live under
 * `mcpProfile.initialize`; the protocol-version pin lives at
 * `mcpProfile.mcpProtocolVersion` (sibling of `initialize`); the advertised
 * capabilities and visibility policy live at the top level.
 *
 * (Not the public `Host.toJSON()` shape, which uses `mcp.protocolVersion` etc.)
 */
export function hostConnectionProfile(
  hostConfig: Record<string, unknown>
): HostConnectionProfile {
  const mcpProfile = isRecord(hostConfig.mcpProfile)
    ? hostConfig.mcpProfile
    : undefined;
  const initialize =
    mcpProfile && isRecord(mcpProfile.initialize)
      ? mcpProfile.initialize
      : undefined;

  const clientInfo = isRecord(initialize?.clientInfo)
    ? (initialize.clientInfo as {
        name?: string;
        version?: string;
      } & Record<string, unknown>)
    : undefined;

  const supportedProtocolVersions = Array.isArray(
    initialize?.supportedProtocolVersions
  )
    ? (initialize.supportedProtocolVersions as unknown[]).filter(
        (v): v is string => typeof v === "string"
      )
    : undefined;

  const mcpProtocolVersion =
    typeof mcpProfile?.mcpProtocolVersion === "string" &&
    mcpProfile.mcpProtocolVersion !== "auto"
      ? mcpProfile.mcpProtocolVersion
      : undefined;
  const versionNegotiation =
    mcpProfile?.mcpProtocolVersion === undefined &&
    mcpProfile?.versionNegotiation === "legacy-first"
      ? ("legacy-first" as const)
      : undefined;

  // Only `"omit"` says anything at the wire layer. An explicit `"mirror"`
  // and an absent field are the same instruction (mirror), so both leave
  // `mirrorToolParamHeaders` unset rather than pinning `true` — an unknown
  // future literal fails closed the same way, into the conforming default.
  const mirrorToolParamHeaders =
    mcpProfile?.toolParamHeaderMirroring === "omit" ? false : undefined;

  // Same reduction discipline for the sibling conformance knobs: only a
  // recognized NON-default literal produces a wire field.
  const firstPageOnly =
    mcpProfile?.paginationTraversal === "firstPageOnly"
      ? (true as const)
      : undefined;
  const supportsMrtr =
    mcpProfile?.mrtrSupport === "none" ? (false as const) : undefined;
  // Nested record, same discipline as the enum knobs: only an explicit `false`
  // leaf degrades, and an absent or malformed leaf stays conforming. Reduced
  // to just the degraded leaves so an all-conforming host still emits nothing.
  const rawCancellation =
    mcpProfile && isRecord(mcpProfile.toolCallCancellation)
      ? mcpProfile.toolCallCancellation
      : undefined;
  const toolCallCancellation = rawCancellation
    ? Object.fromEntries(
        (["legacy", "modern"] as const)
          .filter((key) => rawCancellation[key] === false)
          .map((key) => [key, false])
      )
    : undefined;
  // A nested record rather than an enum, but the same discipline: only an
  // explicit `false` leaf degrades, and absent stays absent. Narrowed like
  // `initialize` above — `mcpProfile` is an untyped record here.
  const toolListChanged =
    mcpProfile && isRecord(mcpProfile.toolListChanged)
      ? mcpProfile.toolListChanged
      : undefined;
  const suppressListenChannel =
    toolListChanged?.listens === false ? (true as const) : undefined;
  const dropToolListChanged =
    toolListChanged?.refetches === false ? (true as const) : undefined;

  const clientCapabilities = isRecord(hostConfig.clientCapabilities)
    ? hostConfig.clientCapabilities
    : undefined;

  const { respectToolVisibility } = extractHostExecutionPolicy(hostConfig);

  return {
    ...(clientInfo ? { clientInfo } : {}),
    ...(clientCapabilities ? { clientCapabilities } : {}),
    ...(supportedProtocolVersions && supportedProtocolVersions.length > 0
      ? { supportedProtocolVersions }
      : {}),
    ...(mcpProtocolVersion ? { mcpProtocolVersion } : {}),
    ...(versionNegotiation ? { versionNegotiation } : {}),
    ...(mirrorToolParamHeaders === false
      ? { mirrorToolParamHeaders: false }
      : {}),
    ...(firstPageOnly ? { firstPageOnly } : {}),
    ...(supportsMrtr === false ? { supportsMrtr: false } : {}),
    ...(toolCallCancellation && Object.keys(toolCallCancellation).length > 0
      ? { toolCallCancellation }
      : {}),
    ...(suppressListenChannel ? { suppressListenChannel } : {}),
    ...(dropToolListChanged ? { dropToolListChanged } : {}),
    respectToolVisibility,
  };
}

/**
 * Merge a host's connection pins onto ONE MCP server config, so a client
 * connects "as" that host: the same `initialize` identity, capabilities and
 * protocol pins the playground sends.
 *
 * The HTTP-only fields (the stateless wire-mode pin and SEP-2243 parameter
 * mirroring) are applied only to a `url` config; the client-conformance knobs
 * (first-page-only pagination, no MRTR, per-era cancellation, the listen
 * channel and `tools/list_changed` handling) are not transport-specific and
 * apply to stdio too, so `--host` means the same thing on both, as the app's
 * connections do (`effective-auth.ts`).
 *
 * Moved from the CLI's `host-resolve.ts` so the CLI and the SDK's local
 * suite-file runner share one mapping. Generic over the config record so this
 * browser-safe module needs no transport types.
 */
export function applyHostConnectionProfile<T extends object>(
  config: T,
  host: HostConnectionProfile
): T {
  const identity = {
    ...(host.clientInfo ? { clientInfo: host.clientInfo } : {}),
    ...(host.clientCapabilities
      ? { clientCapabilities: host.clientCapabilities }
      : {}),
    ...(host.supportedProtocolVersions
      ? { supportedProtocolVersions: host.supportedProtocolVersions }
      : {}),
  };
  const httpOnly =
    "url" in config
      ? {
          ...(host.mcpProtocolVersion
            ? { mcpProtocolVersion: host.mcpProtocolVersion }
            : {}),
          ...(host.versionNegotiation
            ? { versionNegotiation: host.versionNegotiation }
            : {}),
          ...(host.mirrorToolParamHeaders === false
            ? { mirrorToolParamHeaders: false }
            : {}),
        }
      : {};
  const conformance = {
    ...(host.firstPageOnly ? { firstPageOnly: true } : {}),
    ...(host.supportsMrtr === false ? { supportsMrtr: false } : {}),
    ...(host.toolCallCancellation &&
    Object.keys(host.toolCallCancellation).length > 0
      ? { toolCallCancellation: { ...host.toolCallCancellation } }
      : {}),
    ...(host.suppressListenChannel ? { suppressListenChannel: true } : {}),
    ...(host.dropToolListChanged ? { dropToolListChanged: true } : {}),
  };
  return {
    ...config,
    ...identity,
    ...httpOnly,
    ...conformance,
  } as T;
}

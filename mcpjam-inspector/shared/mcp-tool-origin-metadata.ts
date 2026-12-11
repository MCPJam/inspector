import type { JSONObject, JSONValue } from "@ai-sdk/provider";

const MCPJAM_PROVIDER_METADATA_KEY = "mcpjam";

export function readPageToolAttributionMetadata(metadata: unknown): unknown {
  if (!isRecord(metadata) || !isRecord(metadata.mcpjam)) return undefined;
  return metadata.mcpjam.pageTool;
}

export function mergePageToolAttributionMetadata(
  metadata: unknown,
  attribution: { rawName: string; origin: string } | undefined,
): McpToolOriginProviderMetadata | undefined {
  const base = toProviderMetadata(metadata);
  // A resumed call keeps the name it was originally advertised under.
  if (!attribution || readPageToolAttributionMetadata(base) !== undefined) {
    return Object.keys(base).length ? base : undefined;
  }
  return {
    ...base,
    mcpjam: { ...base.mcpjam, pageTool: { ...attribution } },
  };
}

/**
 * Marks a tool call the model emitted but that was rejected before it ran
 * (an unknown name, or input the schema refused). The engine keeps the call
 * and its error result in history so the model can read the error and retry;
 * the mark is how the backend-history scrub tells such a call from one whose
 * tool has since disappeared.
 */
export function markRejectedToolCallMetadata(
  metadata: unknown,
): McpToolOriginProviderMetadata {
  const base = toProviderMetadata(metadata);
  return {
    ...base,
    mcpjam: { ...base.mcpjam, rejectedToolCall: true },
  };
}

export function isRejectedToolCallMetadata(metadata: unknown): boolean {
  return (
    isRecord(metadata) &&
    isRecord(metadata.mcpjam) &&
    metadata.mcpjam.rejectedToolCall === true
  );
}

export type McpToolOriginProviderMetadata = Record<string, JSONObject>;

export type McpWidgetExecutionContext = {
  owner: {
    kind: "chat";
    userId: string;
    serverId: string;
    harnessSessionId: string;
    connectionId?: string;
  };
  parentExecutionId: string;
};

export function mergeMcpWidgetContext(
  metadata: unknown,
  context: McpWidgetExecutionContext | undefined,
  delivery?: "native" | "bridge",
) {
  const base = toProviderMetadata(metadata);
  return context
    ? {
        ...base,
        mcpjam: {
          ...base.mcpjam,
          widgetContext: context,
          ...(delivery
            ? {
                upstreamMcpClient: delivery === "bridge" ? "mcpjam" : "harness",
                mcpDelivery: delivery,
              }
            : {}),
        },
      }
    : metadata;
}

export function readMcpWidgetContext(
  metadata: unknown,
): McpWidgetExecutionContext | undefined {
  if (!isRecord(metadata) || !isRecord(metadata.mcpjam)) return;
  const value = metadata.mcpjam.widgetContext;
  if (
    !isRecord(value) ||
    typeof value.parentExecutionId !== "string" ||
    !isRecord(value.owner)
  )
    return;
  const owner = value.owner;
  if (
    owner.kind !== "chat" ||
    typeof owner.userId !== "string" ||
    typeof owner.serverId !== "string" ||
    typeof owner.harnessSessionId !== "string" ||
    (owner.connectionId !== undefined && typeof owner.connectionId !== "string")
  )
    return;
  return {
    parentExecutionId: value.parentExecutionId,
    owner: {
      kind: "chat",
      userId: owner.userId,
      serverId: owner.serverId,
      harnessSessionId: owner.harnessSessionId,
      ...(typeof owner.connectionId === "string"
        ? { connectionId: owner.connectionId }
        : {}),
    },
  };
}

/** Presentation is signed separately and grants no widget execution authority. */
export function hasMcpResultPresentation(metadata: unknown): boolean {
  return !!readMcpWidgetContext(metadata) ||
    (isRecord(metadata) && isRecord(metadata.mcpjam) && metadata.mcpjam.resultPresentation === true);
}

export function mergeMcpOriginalResult(
  metadata: unknown,
  result: unknown,
): McpToolOriginProviderMetadata | undefined {
  const base = toProviderMetadata(metadata);
  if (
    (!hasMcpResultPresentation(base) && !readMcpToolOriginServerId(base)) ||
    result === undefined
  )
    return Object.keys(base).length ? base : undefined;
  return toProviderMetadata({
    ...base,
    mcpjam: { ...base.mcpjam, originalResult: result },
  });
}

export function hasMcpToolResultSignature(metadata: unknown): boolean {
  return (
    isRecord(metadata) &&
    isRecord(metadata[MCPJAM_PROVIDER_METADATA_KEY]) &&
    typeof metadata[MCPJAM_PROVIDER_METADATA_KEY].resultSig === "string" &&
    metadata[MCPJAM_PROVIDER_METADATA_KEY].resultSig.length > 0
  );
}

export function stripMcpOriginalResult(
  metadata: unknown,
): McpToolOriginProviderMetadata | undefined {
  const copy = toProviderMetadata(metadata);
  const mcpjam = copy[MCPJAM_PROVIDER_METADATA_KEY];
  if (!isRecord(mcpjam) || !("originalResult" in mcpjam)) {
    return Object.keys(copy).length ? copy : undefined;
  }
  const { originalResult: _originalResult, ...remaining } = mcpjam;
  if (Object.keys(remaining).length) {
    copy[MCPJAM_PROVIDER_METADATA_KEY] = remaining;
  } else {
    delete copy[MCPJAM_PROVIDER_METADATA_KEY];
  }
  return Object.keys(copy).length ? copy : undefined;
}

export function readMcpOriginalResult(metadata: unknown): unknown {
  if (
    !isRecord(metadata) ||
    !isRecord(metadata.mcpjam) ||
    (!hasMcpResultPresentation(metadata) && !readMcpToolOriginServerId(metadata))
  )
    return;
  return metadata.mcpjam.originalResult;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isJsonValue(value: unknown): value is JSONValue {
  if (value === null) return true;
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (Array.isArray(value)) return value.every(isJsonValue);
  return isJsonObject(value);
}

function isJsonObject(value: unknown): value is JSONObject {
  if (!isRecord(value)) return false;
  return Object.values(value).every(
    (entry) => entry === undefined || isJsonValue(entry)
  );
}

function toProviderMetadata(
  metadata: unknown
): McpToolOriginProviderMetadata {
  if (!isRecord(metadata)) return {};
  const out: McpToolOriginProviderMetadata = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (isJsonObject(value)) {
      out[key] = value;
    }
  }
  return out;
}

export function readMcpToolOriginServerId(
  metadata: unknown
): string | undefined {
  if (!isRecord(metadata)) return undefined;
  const mcpjam = metadata[MCPJAM_PROVIDER_METADATA_KEY];
  if (!isRecord(mcpjam)) return undefined;
  const serverId = mcpjam.serverId;
  return typeof serverId === "string" && serverId.length > 0
    ? serverId
    : undefined;
}

export function mergeMcpToolOriginMetadata(
  metadata: unknown,
  serverId: string | undefined
): McpToolOriginProviderMetadata | undefined {
  const base = toProviderMetadata(metadata);
  if (!serverId) {
    return Object.keys(base).length > 0 ? base : undefined;
  }

  const existingMcpjam = isJsonObject(base[MCPJAM_PROVIDER_METADATA_KEY])
    ? base[MCPJAM_PROVIDER_METADATA_KEY]
    : {};
  return {
    ...base,
    [MCPJAM_PROVIDER_METADATA_KEY]: {
      ...existingMcpjam,
      serverId,
    },
  };
}

export function stripMcpToolOriginMetadata(
  metadata: unknown
): McpToolOriginProviderMetadata | undefined {
  const copy = toProviderMetadata(metadata);
  delete copy[MCPJAM_PROVIDER_METADATA_KEY];
  return Object.keys(copy).length > 0 ? copy : undefined;
}

/**
 * The document generation a `webmcp_*` call was minted against, as it rides
 * the tool-call part.
 *
 * WHY IT RIDES THE TOOL CALL. An approval pauses the turn and resumes in a
 * NEW request, whose tool set is rebuilt from the page as it is THEN. The
 * tool the model called and the tool that now carries its name can be two
 * different registrations — a reload re-registers, a navigation replaces —
 * and the approved arguments would run against the second. The binding the
 * call was decided from has to travel with the call; the tool-call part's
 * provider metadata is the one field the AI SDK carries server → client →
 * server unchanged (`callProviderMetadata` ⇄ `providerOptions`), and it is
 * already the channel the MCP server id uses above.
 */
export interface PageToolBindingMetadata {
  bootId: string;
  tabId: string;
  navCounter: number;
  frameId: string;
  registrationSeq: number;
}

const PAGE_TOOL_BINDING_KEY = "pageToolBinding";

export function readPageToolBinding(
  metadata: unknown
): PageToolBindingMetadata | undefined {
  if (!isRecord(metadata)) return undefined;
  const mcpjam = metadata[MCPJAM_PROVIDER_METADATA_KEY];
  if (!isRecord(mcpjam)) return undefined;
  const binding = mcpjam[PAGE_TOOL_BINDING_KEY];
  if (!isRecord(binding)) return undefined;
  const { bootId, tabId, navCounter, frameId, registrationSeq } = binding;
  if (
    typeof bootId !== "string" ||
    typeof tabId !== "string" ||
    typeof navCounter !== "number" ||
    typeof frameId !== "string" ||
    typeof registrationSeq !== "number"
  ) {
    return undefined;
  }
  return { bootId, tabId, navCounter, frameId, registrationSeq };
}

/**
 * Record the binding on a tool call's metadata — ONLY IF NONE IS THERE.
 *
 * A part that already carries one is a call from an earlier request, and the
 * binding it carries is the one the person approved against. Overwriting it
 * with the current tool's would make the comparison in the tool's `execute`
 * always succeed, which is the substitution it exists to refuse.
 */
export function mergePageToolBindingMetadata(
  metadata: unknown,
  binding: PageToolBindingMetadata | undefined
): McpToolOriginProviderMetadata | undefined {
  const base = toProviderMetadata(metadata);
  if (!binding || readPageToolBinding(base)) {
    return Object.keys(base).length > 0 ? base : undefined;
  }
  const existingMcpjam = isJsonObject(base[MCPJAM_PROVIDER_METADATA_KEY])
    ? base[MCPJAM_PROVIDER_METADATA_KEY]
    : {};
  return {
    ...base,
    [MCPJAM_PROVIDER_METADATA_KEY]: {
      ...existingMcpjam,
      [PAGE_TOOL_BINDING_KEY]: { ...binding },
    },
  };
}

export function samePageToolBinding(
  a: PageToolBindingMetadata,
  b: PageToolBindingMetadata
): boolean {
  return (
    a.bootId === b.bootId &&
    a.tabId === b.tabId &&
    a.navCounter === b.navCounter &&
    a.frameId === b.frameId &&
    a.registrationSeq === b.registrationSeq
  );
}

export interface McpConnectionAttribution {
  serverId: string;
  connectionId: string;
  label: string;
  profileId?: string;
  /**
   * The server's only login (see `AuthorizedOAuthConnection.implicit`).
   * Server-side bindings still see it; tool-call metadata never carries it.
   */
  implicit?: true;
}
export function mergeMcpToolConnectionMetadata(
  metadata: unknown,
  connection: McpConnectionAttribution | undefined,
) {
  const base = toProviderMetadata(metadata);
  // An implicit login is not an account choice: stamping it would mark every
  // single-account call as "ran on a specific account" (and disable Run).
  if (!connection || connection.implicit || base.mcpjam?.connection)
    return Object.keys(base).length ? base : undefined;
  return { ...base, mcpjam: { ...base.mcpjam, connection: { ...connection } } };
}
export function toolConnectionAttribution(
  tool: unknown,
  input: unknown,
  toolCallId?: unknown,
): McpConnectionAttribution | undefined {
  const t = tool as
    | {
        _connectionForInput?: (input: unknown) => {
          serverId: string;
          connectionId: string;
          label: string;
          profile?: { id: string };
          implicit?: boolean;
        };
        _connectionForCall?: (id: string) => {
          serverId: string;
          connectionId: string;
          label: string;
          profile?: { id: string };
          implicit?: boolean;
        };
      }
    | undefined;
  const c =
    (typeof toolCallId === "string"
      ? t?._connectionForCall?.(toolCallId)
      : undefined) ?? t?._connectionForInput?.(input);
  return c
    ? {
        serverId: c.serverId,
        connectionId: c.connectionId,
        label: c.label,
        ...(c.profile ? { profileId: c.profile.id } : {}),
        ...(c.implicit ? { implicit: true as const } : {}),
      }
    : undefined;
}

/**
 * The connection a tool call was routed through, when one was recorded. Absent
 * for every server with a single credential — attribution is only stamped once
 * a server has more than one connection live.
 */
export function readMcpToolConnectionId(
  metadata: unknown
): string | undefined {
  if (!isRecord(metadata)) return undefined;
  const mcpjam = metadata[MCPJAM_PROVIDER_METADATA_KEY];
  if (!isRecord(mcpjam)) return undefined;
  const connection = mcpjam.connection;
  if (!isRecord(connection)) return undefined;
  const connectionId = connection.connectionId;
  return typeof connectionId === "string" && connectionId.length > 0
    ? connectionId
    : undefined;
}

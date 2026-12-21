import { compactInventory, type ClaudeInventory } from "@/shared/claude-inventory";
import { CLAUDE_PROOF, type ClaudeEvidence } from "./harness/claude-evidence.js";
import { completedTurnPersistence, retryableIngest, type CompletedTurnOwner } from "../services/completed-turn-persistence.js";
import type { InterruptedTurnLease } from "../services/hosted-interrupted-chat-save.js";
import {
  classifySuccessBody,
  confirmsTranscriptCommit,
  createTurnTraceUpdateId,
  expectedTurnTraceReceipt,
  matchingTurnTraceReceipt,
  type PersistedTurnTraceReceipt,
} from "./turn-trace-receipt.js";
import type { HarnessMcpAtTurn } from "@mcpjam/sdk/host-config/internal";
import type { SetupAtTurn } from "../services/chat-turn/setup-manifest.js";
import type { PersistedRequestPayloadEntry } from "@/shared/live-chat-trace";
import type { ResumeExecutionTarget } from "@/shared/execution-target";
import type { MintedPageToolRecord } from "@/shared/declared-tools";
import type { Context } from "hono";
import type { ChatMultiModelColumn, ChatRewind } from "@/shared/chat-v2";
import type {
  ModelReasoningEffort,
  RequestedModelSelection,
} from "@mcpjam/sdk/browser";
import type {
  Harness,
  McpToolResultImageRenderingPolicy,
  ModelVisibleMcpToolResults,
} from "@mcpjam/sdk/host-config/internal";
import { logger } from "./logger";
import { getRequestLogger } from "./request-logger";
import type { UIMessageChunk } from "ai";
import {
  PERSIST_RECEIPT_PART_TYPE,
  type PersistReceiptData,
} from "@/shared/persist-receipt";
import type { EvalTraceSpan } from "@/shared/eval-trace";
import type { SecretScrubber } from "./secrets/secret-scrubber";
import type { LiveChatTraceUsage } from "@/shared/live-chat-trace";
import type { ChatOrigin } from "./chat-origin.js";
import type { EventAtTurn } from "@/shared/event-at-turn";
import type { AppMessageAtTurn } from "@/shared/app-message-at-turn";
import type { ClientPageStamp } from "@/shared/client-page-version";
import { serviceCredentialHeaders } from "../services/service-credential.js";

const DEFAULT_INGEST_TIMEOUT_MS = 5_000;
/**
 * Backoff before retry 1 and retry 2. Only transient failures are retried, so
 * the ceiling is deliberately low — this runs while the SSE stream is held open
 * waiting to close.
 */
const INGEST_RETRY_DELAYS_MS = [500, 1_500] as const;
/**
 * Ceiling on the retry sequence: attempts and backoff together never push the
 * persist past this. A real deadline, not a nominal one — each attempt's
 * timeout is clamped to the budget that remains, so a receipt-gated stream
 * close cannot hang past it.
 *
 * A caller that asks for a per-attempt timeout LONGER than this still gets one
 * full attempt (it asked for that wait explicitly); the budget then bounds the
 * retries rather than truncating the request the caller configured. No live
 * caller does this today — every rail takes the 5s default.
 */
const INGEST_TOTAL_BUDGET_MS = 15_000;
const MAX_RESPONSE_PREVIEW_CHARS = 200;

export type PersistChatFailureKind =
  | "timeout"
  | "http_error"
  /** 2xx whose body could not be read, or carried no version to sync to. */
  | "protocol_error"
  | "exception";

/**
 * What actually happened to a turn's persist.
 *
 * The server awaits the ingest and holds this result in hand; before this
 * existed it threw the result away and returned `void`, leaving the client to
 * infer success by polling a version counter from the outside. Every failure
 * mode was silent, which is how hosted turns went missing without anyone —
 * user, client, or log — being told.
 */
type PossibleIngestCommit = "committed" | "unknown";

export type PersistChatOutcome =
  | { outcome: "saved"; version: number; sessionDocId?: string; inventoryRevision?: string; turnTraceReceipt?: PersistedTurnTraceReceipt }
  /** The backend recognized this exact turnId as already applied. As good as saved. */
  | { outcome: "duplicate"; version: number; sessionDocId?: string; inventoryRevision?: string; turnTraceReceipt?: PersistedTurnTraceReceipt }
  /** Legacy count-based replay skip (old backend, or a payload with no turnId). */
  | { outcome: "skipped"; version?: number; sessionDocId?: string; commitDisposition?: PossibleIngestCommit }
  | { outcome: "conflict"; currentVersion?: number; commitDisposition?: PossibleIngestCommit }
  | {
      outcome: "failed";
      failureKind: PersistChatFailureKind;
      status?: number;
      commitDisposition?: PossibleIngestCommit | "not-committed";
      retryHandle?: string;
      retryProjectId?: string;
    }
  | {
      outcome: "not-attempted";
      reason: "no-convex-url" | "no-auth" | "no-session-id";
    };

/**
 * Headers worth forwarding from the browser request to the Convex ingestion
 * endpoint so that usage-insights enrichment (device, language) works.
 */
const ENRICHMENT_HEADERS_TO_FORWARD = [
  "user-agent",
  "accept-language",
] as const;

/**
 * Pick enrichment-relevant headers from an incoming request so they can be
 * forwarded to the Convex `/ingest-chat` endpoint.
 */
export function pickEnrichmentHeaders(
  reqHeaders: { get(name: string): string | null | undefined } | Headers,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of ENRICHMENT_HEADERS_TO_FORWARD) {
    const value =
      typeof reqHeaders.get === "function" ? reqHeaders.get(name) : undefined;
    if (value) {
      result[name] = value;
    }
  }
  return result;
}

export interface ResumeConfig {
  /** Destination of the last saved turn; re-authorized when resumed. */
  executionTarget?: ResumeExecutionTarget;
  systemPrompt?: string;
  temperature?: number;
  /**
   * The reasoning effort the conversation ran at, so a reopened chat restores
   * it. Mirrors `chatResumeConfigValidator.reasoningEffort` in the backend;
   * absent when the turn had none.
   */
  reasoningEffort?: ModelReasoningEffort;
  requireToolApproval?: boolean;
  requireNativeToolDiscovery?: boolean;
  respectToolVisibility?: boolean;
  runUnloadedToolCalls?: boolean;
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
  mcpToolResultImageRendering?: McpToolResultImageRenderingPolicy;
  selectedServers?: string[];
  /**
   * Agent-Playground FIRST-TURN PINS (`origin: "api"` sessions).
   *
   * Hand-mirrored from `chatResumeConfigValidator` in the backend. These four
   * are the fields the ingest boundary protects with `preserveAgentResumePins`
   * — first-write-wins, so a continuation cannot swap the model, the tool
   * policy, or the target out from under a session that already pinned them.
   * The route's own `CONFIG_ON_CONTINUATION` check is the friendly error; this
   * is the guarantee.
   *
   * Adding a field here is NOT enough to make it persist: the backend's HTTP
   * ingest projects `resumeConfig` through an explicit allowlist, so a new key
   * that is not in `AGENT_RESUME_PIN_KEYS` (and its projection) validates,
   * returns 200, and is silently dropped.
   */
  modelId?: string;
  toolMode?: AgentTurnToolMode;
  environmentId?: string;
  serverIds?: string[];
}

/**
 * Tool-effects policy for an agent Playground turn.
 *
 * `read_only` advertises only tools whose `annotations.readOnlyHint === true`;
 * `auto` advertises everything the target exposes and may therefore cause
 * external side effects through arbitrary third-party tools. The hint is
 * SERVER-ASSERTED — a server is free to mislabel a mutating tool — so this is
 * a policy the host applies, not a guarantee the host can verify.
 */
export type AgentTurnToolMode = "read_only" | "auto";

/**
 * Direct-chat host configuration sent alongside the transcript so the backend
 * can dedupe per-turn config into `hostConfigs`. Mirrors the `HostConfigPayload`
 * shape accepted by the Convex `/ingest-chat` route. Only emitted for direct
 * chats (serverShare and scenario flows skip it).
 *
 * Phase 3 read switch: `hostStyle` carries the real host style. HostConfig v2
 * treats this as an extensible string (Claude, ChatGPT, Cursor, Codex, custom
 * hosts, etc.); old inspector builds that send `"direct"` are still accepted
 * by the backend and normalized there.
 */
export type DirectChatHostStyle = string;
export interface DirectHostConfig {
  hostStyle: DirectChatHostStyle;
  systemPrompt: string;
  modelId: string;
  temperature: number;
  requireToolApproval: boolean;
  requireNativeToolDiscovery?: boolean;
  /**
   * Optional SEP-1865 visibility filter switch. Undefined means "use the
   * spec default" — the backend's hostConfigV2 canonicalizer drops
   * `undefined` so pre-feature rows stay byte-identical.
   */
  respectToolVisibility?: boolean;
  runUnloadedToolCalls?: boolean;
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
  mcpToolResultImageRendering?: McpToolResultImageRenderingPolicy;
  selectedServerIds: string[];
}

/**
 * Build a contract-safe direct `hostConfig` payload from the inspector's
 * loose runtime values. Coerces undefined `systemPrompt` / `temperature` /
 * `requireToolApproval` / `selectedServerIds` into the types the backend's
 * `isHostConfigPayload` guard requires — without this, paths like GPT-5 (where
 * `resolvedTemperature` is undefined) would fail the guard and skip with
 * `missing_field`.
 *
 * `hostStyle` defaults to `"claude"` when the caller doesn't supply one.
 * Old call sites that used to hardcode `"direct"` should pass the
 * resolved chat-tab host style instead — see ChatTabV2's hydration
 * from project default for the source of truth.
 */
export function buildDirectHostConfig(input: {
  modelId: string;
  hostStyle?: DirectChatHostStyle;
  systemPrompt?: string;
  requestedTemperature?: number;
  resolvedTemperature?: number;
  requireToolApproval?: boolean;
  requireNativeToolDiscovery?: boolean;
  respectToolVisibility?: boolean;
  runUnloadedToolCalls?: boolean;
  modelVisibleMcpToolResults?: ModelVisibleMcpToolResults;
  mcpToolResultImageRendering?: McpToolResultImageRenderingPolicy;
  selectedServerIds?: string[];
}): DirectHostConfig {
  const {
    modelId,
    hostStyle,
    systemPrompt,
    requestedTemperature,
    resolvedTemperature,
    requireToolApproval,
    requireNativeToolDiscovery,
    respectToolVisibility,
    runUnloadedToolCalls,
    modelVisibleMcpToolResults,
    mcpToolResultImageRendering,
    selectedServerIds,
  } = input;
  return {
    hostStyle: hostStyle ?? "claude",
    systemPrompt: systemPrompt ?? "",
    modelId,
    temperature:
      typeof resolvedTemperature === "number"
        ? resolvedTemperature
        : typeof requestedTemperature === "number"
        ? requestedTemperature
        : 0.7,
    requireToolApproval: requireToolApproval === true,
    ...(requireNativeToolDiscovery !== undefined ? { requireNativeToolDiscovery } : {}),
    // Pass through verbatim so undefined-vs-set semantics survive into
    // the backend canonicalizer (drops undefined; keeps explicit false).
    ...(respectToolVisibility !== undefined ? { respectToolVisibility } : {}),
    ...(runUnloadedToolCalls !== undefined ? { runUnloadedToolCalls } : {}),
    ...(modelVisibleMcpToolResults !== undefined
      ? { modelVisibleMcpToolResults }
      : {}),
    ...(mcpToolResultImageRendering !== undefined
      ? { mcpToolResultImageRendering }
      : {}),
    selectedServerIds: selectedServerIds ?? [],
  };
}

/**
 * Shape of a single completed chat turn's trace as it flows from the stream
 * producers (`streamDirectChatWithLiveTrace`, `handleMCPJamFreeChatModel`)
 * through `persistChatSessionToConvex` to the Convex `/ingest-chat` handler.
 * Kept in one place so the producer callbacks and the wire body can't drift.
 */
export interface PersistedTurnTrace {
  claudeInventory?: ClaudeInventory;
  clientActions?: import("@mcpjam/sdk/contract").ClientActionReceipt[];
  clientActionsOmitted?: number;
  runUnloadedToolCalls?: boolean;
  engineVersion?: string;
  /**
   * The client page a run's or a tester's turn was drawn on, which
   * `engineVersion` can't say. Inside the turn trace like `skillsAtTurn`; a
   * turn drawn on any other page carries none.
   */
  clientPage?: ClientPageStamp;
  setupAtTurn?: SetupAtTurn;
  connectionsAtTurn?: Array<{
    serverId: string;
    connectionId: string;
    label: string;
    profileId?: string;
  }>;
  requestPayloads?: PersistedRequestPayloadEntry[];
  turnId: string;
  browserAtTurn?: {
    browserSessionId: string;
    bootId?: string;
    box?: { sandboxRowId: string } | { computerId: string };
  };
  promptIndex: number;
  startedAt: number;
  endedAt: number;
  spans: EvalTraceSpan[];
  usage?: LiveChatTraceUsage;
  finishReason?: string;
  modelId: string;
  /**
   * Which skills and which environment this turn ran with, echoed from the
   * backend's per-entry `provenance` rows (see
   * `services/environments/live-turn-skills.ts` `turnSkillProvenance`).
   *
   * Carried INSIDE the turn trace, not beside it, for two reasons. The binding
   * is per-TURN — a session live-follows Latest, so an edit changes what the
   * NEXT turn runs. And `buildIngestBody` serializes `turnTrace` whole, so
   * these fields reach the wire with NO change to the body builder: do not
   * "fix" that by adding them to its spread.
   *
   * Ids are opaque strings here. The backend normalizes and tenancy-checks
   * every one and strips what fails, so this side never needs to.
   */
  skillsAtTurn?: Array<Record<string, unknown>>;
  environmentAtTurn?: {
    environmentId: string;
    name: string;
    revision: number;
  };
  /**
   * The page's WebMCP tools this turn ADVERTISED, and the exact document
   * generation each was bound to.
   *
   * PERSISTED, not derived. The live tool set describes the page the browser is
   * on NOW; a conversation reopened tomorrow would attribute its cards to
   * whatever tool happens to carry that name then, and the Raw view would show
   * a request that was never sent. Follows the `skillsAtTurn` precedent exactly
   * — carried INSIDE the turn trace, which `buildIngestBody` serializes whole,
   * so this reaches the wire with no change to the body builder.
   *
   * The backend validates and strips what it does not recognize, so this side
   * never needs to; until its validator lands the field is dropped server-side
   * and Raw falls back to synthesizing from the live browser, with a note
   * saying so.
   */
  pageToolsAtTurn?: MintedPageToolRecord[];
  /**
   * Which MCP route a harness turn ran on, and why. Inside the turn trace like
   * `skillsAtTurn`, so it reaches the wire with no change to the body builder;
   * the backend drops a receipt it cannot parse and keeps the trace.
   */
  harnessMcpAtTurn?: HarnessMcpAtTurn;
  /**
   * The MCP event that started this turn. Inside the turn trace like
   * `skillsAtTurn`, so it reaches the wire with no change to the body builder;
   * the backend drops a record it cannot parse and keeps the trace.
   */
  eventAtTurn?: EventAtTurn;
  /** The App whose `ui/message` started this turn, carried the same way. */
  appMessageAtTurn?: AppMessageAtTurn;
  /** How the turn ended, set only by the chat screen's engines (`mcpjam.turn.outcome`). */
  outcome?: "completed" | "failed";
}

// Its own import-free module so `log-events.ts`, which the client typecheck
// reaches, can name it without pulling in this file's server imports.
export type { ChatOrigin };

export type SwarmInputOrigin = "mcp_app" | "persona_typed";

interface PersistChatSessionOptions {
  claudeEvidence?: ClaudeEvidence;
  interruptedLease?: InterruptedTurnLease;
  chatSessionId: string;
  modelId: string;
  /**
   * The selection this turn ran, with the effort it applied
   * (`ranTurnSelection`). The session records it beside `modelId`; last turn
   * wins, and a turn that sends none clears it.
   */
  modelSelection?: RequestedModelSelection;
  /**
   * Who paid for the turn's model spend. Hand-mirrors the backend's
   * `chatModelSourceValidator`.
   *
   * `"external-account"` — the customer's own account with the RUNTIME vendor
   * (Cursor), where MCPJam holds no model credential at all. Distinct from
   * `"byok"` on purpose: both mean "MCPJam is not charged", but byok also
   * asserts a configured model PROVIDER and its key, which an external-account
   * turn does not have.
   */
  modelSource: "mcpjam" | "byok" | "local_byok" | "external-account";
  authHeader?: string;
  authorizationFailure?: { status?: number };
  refreshInterruptedAuthorization?: () => Promise<string>;
  retryOwner?: CompletedTurnOwner;
  projectId?: string;
  sourceType?: "scenario" | "direct" | "eval" | "swarm" | "event";
  origin: ChatOrigin;
  directVisibility?: "private" | "project";
  surface?: "preview" | "share_link";
  scenarioId?: string;
  serverId?: string;
  visitorDisplayName?: string;
  sessionMessages?: unknown[];
  /** Host-only annotations keyed to positions in this exact transcript. */
  swarmInputOrigins?: { messageIndex: number; origin: SwarmInputOrigin }[];
  messages?: unknown[];
  /**
   * The system prompt as SENT — turn-injected sections included.
   *
   * Evidence, not configuration. It is what the Raw view and
   * `get_chat_session` show, so it has to be the string the model actually
   * received: the host prompt plus whatever the turn added (the server-skill
   * catalog, widget model context, the environment block, sandbox notices).
   *
   * NOT the same field as `resumeConfig.systemPrompt`, which is the RAW host
   * prompt a resumed turn replays. Turn-injected content is true of the turn
   * that happened and not of the next one, so the two must not be merged —
   * see the comment at the hosted persist call.
   */
  systemPrompt?: string;
  responseMessages?: unknown[];
  assistantText?: string;
  toolCalls?: unknown[];
  toolResults?: unknown[];
  usage?: { inputTokens: number; outputTokens: number };
  finishReason?: string;
  startedAt: number;
  lastActivityAt?: number;
  timeoutMs?: number;
  requireTraceReceipt?: boolean;
  turnTraceExpectedPreviousUpdateId?: string | null;
  resumeConfig?: ResumeConfig;
  expectedVersion?: number;
  rewind?: ChatRewind;
  multiModel?: ChatMultiModelColumn;
  turnTrace?: PersistedTurnTrace;
  turnLeaseOwnerToken?: string;
  /**
   * Materialized project secrets this turn delivered into the sandbox, so their
   * values are replaced with `[secret:NAME]` before anything is persisted.
   *
   * Applied at the SERIALIZED body (see `buildIngestBody`) rather than field by
   * field: this options object grows a new payload-bearing field every few
   * releases, and a per-field scrub is a list somebody eventually forgets to
   * extend. One pass over the bytes that actually leave the process cannot be
   * partially applied.
   *
   * Absent on every caller that delivers no secrets, which is almost all of
   * them — a session with nothing registered does no work here at all.
   */
  secretScrubber?: SecretScrubber;
  /**
   * §3: chat-backed harness resume-state commit. Applied ATOMICALLY with the
   * transcript inside the ingest mutation (a failed sidecar commit rolls back
   * the transcript write). Opaque pass-through. `harnessId` is a lane-key
   * dimension (the backend keys per-harness), so it carries the full union.
   */
  harnessSessionCommit?: {
    // `swarm-chat` is the journey-runner continuity lane; the backend derives
    // its journeyRunId/hostId from this ingest's top-level swarm attribution.
    ownerType: "direct-chat" | "scenario-chat" | "swarm-chat";
    chatSessionId: string;
    scenarioId?: string;
    leaseId: string;
    expectedStateVersion: number;
    // The SDK union itself, not a copy: a stale copy here silently drops the
    // session commit for a harness the rest of the stack already runs.
    harnessId: Harness;
    harnessSessionId: string;
    resumeState: unknown;
    computerId: string;
    runtimeFingerprint: string;
    skillsHash?: string;
  };
  hostConfig?: DirectHostConfig;
  /** Headers from the original browser request to forward for usage enrichment (user-agent, accept-language, geo headers). */
  forwardHeaders?: Record<string, string>;
  /**
   * Multi-server MCP tool snapshot present when this ingestion fired. The
   * backend fans it out to per-server `serverInspections` rows for cross-run
   * diffing. Optional: if absent, the backend skips inspection bookkeeping
   * for this session/turn.
   */
  toolSnapshot?: unknown;
  /**
   * Synthetic-session tagging propagated from
   * `server/services/sessionSimulation/runner.ts` into the Convex
   * `chatSessions` row. The backend uses these to (a) badge the thread
   * "Synthetic" in the Sessions list, (b) default
   * `visitorDisplayName = personaLabel` when omitted, (c) exclude the
   * row from semantic clustering, and (d) join the row back to its
   * `scenarioSynthesisRuns` parent for progress polling.
   */
  synthetic?: boolean;
  personaId?: string;
  personaLabel?: string;
  /** Durable roster row id; stamped onto `chatSessions.personaRefId`. */
  personaRefId?: string;
  /**
   * Swarm (journey-execution) attribution. `journeyRunId` is the parent
   * journey run; `hostId` is the pinned host this synthetic session ran
   * against. The backend derives journeyRefId / personaRefId /
   * hostConfigIdAtStart from these + the launcher bearer, LAUNCHER-gates the
   * write, and requires `chatSessionId` to match the claimed attempt.
   */
  journeyRunId?: string;
  hostId?: string;
  /**
   * Opaque swarm execution-target id (Project Environments). Echoed verbatim
   * from the pinned snapshot target so the backend can bind the session to the
   * exact target when two targets share a host. Absent for legacy runs and
   * pre-environments snapshots (the backend's host-only fallback still keys
   * those).
   */
  targetId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeSenderUserId(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function readSenderUserId(message: unknown): string | undefined {
  if (!isRecord(message)) {
    return undefined;
  }

  const senderUserId = normalizeSenderUserId(message.senderUserId);
  if (senderUserId) {
    return senderUserId;
  }

  const metadata = message.metadata;
  if (!isRecord(metadata)) {
    return undefined;
  }

  return normalizeSenderUserId(metadata.senderUserId);
}

/**
 * AI SDK model-message conversion intentionally drops UI-only metadata. For
 * shared direct sessions, carry the current authenticated user's
 * `senderUserId` from the incoming UI transcript onto the persisted trace by
 * user-message ordinal so other collaborators can render the same per-message
 * avatar after the stream is saved. The incoming transcript is client-
 * controlled, so the extracted id is only trusted when it matches the
 * server-authenticated principal for this request.
 */
export function stampSenderUserIdsOnSessionMessages(
  sessionMessages: unknown[],
  sourceMessages: unknown[],
  options?: {
    authenticatedUserId?: string | null;
  },
): unknown[] {
  if (!Array.isArray(sessionMessages) || !Array.isArray(sourceMessages)) {
    return sessionMessages;
  }

  const authenticatedUserId = normalizeSenderUserId(
    options?.authenticatedUserId,
  );
  const senderUserIdsByUserOrdinal = sourceMessages
    .filter((message) => isRecord(message) && message.role === "user")
    .map((message) => {
      const senderUserId = readSenderUserId(message);
      return senderUserId === authenticatedUserId ? senderUserId : undefined;
    });

  if (!senderUserIdsByUserOrdinal.some(Boolean)) {
    return sessionMessages;
  }

  let userOrdinal = 0;
  let changed = false;
  const stampedMessages = sessionMessages.map((message) => {
    if (!isRecord(message) || message.role !== "user") {
      return message;
    }

    const senderUserId = senderUserIdsByUserOrdinal[userOrdinal];
    userOrdinal += 1;
    if (!senderUserId || message.senderUserId === senderUserId) {
      return message;
    }

    changed = true;
    return { ...message, senderUserId };
  });

  return changed ? stampedMessages : sessionMessages;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function sanitizeDiagnosticText(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  const masked = normalized
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[redacted-email]")
    .replace(
      /(\bauthorization\b\s*[:=]\s*)(bearer\s+)?([^"',\s}]+)/gi,
      (_match, prefix: string, scheme?: string) =>
        `${prefix}${scheme ?? ""}[redacted-token]`,
    )
    .replace(/\b(Bearer\s+)[A-Za-z0-9._\-+/=]+\b/gi, "$1[redacted-token]")
    .replace(
      /(["']?(?:api[_-]?key|token|access[_-]?token|refresh[_-]?token)["']?\s*[:=]\s*["']?)([^"',\s}]+)/gi,
      "$1[redacted-secret]",
    )
    .replace(/\bsk-[A-Za-z0-9]+\b/g, "[redacted-secret]");

  if (masked.length <= MAX_RESPONSE_PREVIEW_CHARS) {
    return masked;
  }

  return `${masked.slice(0, MAX_RESPONSE_PREVIEW_CHARS)}...`;
}

async function readResponsePreview(response: Response): Promise<string> {
  const responseText = await response.text().catch(() => "");
  return sanitizeDiagnosticText(responseText);
}
/**
 * Build the `/ingest-chat` request body once, outside the retry loop — every
 * attempt must post byte-identical bytes so `turnId` dedupe can recognize a
 * retry as the same turn.
 */
function buildIngestBody(
  options: PersistChatSessionOptions,
  turnTraceUpdateId?: string,
): string {
  const body = JSON.stringify({
    chatSessionId: options.chatSessionId,
    modelId: options.modelId,
    ...(options.modelSelection
      ? { modelSelection: options.modelSelection }
      : {}),
    modelSource: options.modelSource,
    ...(options.projectId ? { projectId: options.projectId } : {}),
    ...(options.sourceType ? { sourceType: options.sourceType } : {}),
    origin: options.origin,
    ...(options.directVisibility
      ? { directVisibility: options.directVisibility }
      : {}),
    ...(options.surface ? { surface: options.surface } : {}),
    ...(options.scenarioId ? { scenarioId: options.scenarioId } : {}),
    // `accessVersion` is deliberately NOT sent: the backend's ingest
    // query never reads it, and ingestion is deliberately NOT version
    // enforced — it persists a turn that ALREADY ran, so a rebind
    // landing mid-turn must not cost the transcript. Auth here stays the
    // grant check (resolveHostedSessionAccess by scenarioId).
    ...(options.serverId ? { serverId: options.serverId } : {}),
    ...(options.visitorDisplayName
      ? { visitorDisplayName: options.visitorDisplayName }
      : {}),
    ...(options.sessionMessages
      ? { sessionMessages: options.sessionMessages }
      : {}),
    ...(options.swarmInputOrigins?.length
      ? { swarmInputOrigins: options.swarmInputOrigins }
      : {}),
    ...(options.messages ? { messages: options.messages } : {}),
    ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
    ...(options.responseMessages
      ? { responseMessages: options.responseMessages }
      : {}),
    ...(options.assistantText ? { assistantText: options.assistantText } : {}),
    ...(options.toolCalls ? { toolCalls: options.toolCalls } : {}),
    ...(options.toolResults ? { toolResults: options.toolResults } : {}),
    ...(options.usage ? { usage: options.usage } : {}),
    ...(options.finishReason ? { finishReason: options.finishReason } : {}),
    startedAt: options.startedAt,
    ...(options.lastActivityAt
      ? { lastActivityAt: options.lastActivityAt }
      : {}),
    ...(options.resumeConfig ? { resumeConfig: options.resumeConfig } : {}),
    ...(options.expectedVersion !== undefined
      ? { expectedVersion: options.expectedVersion }
      : {}),
    // Turn identity, so the backend dedupes on WHICH turn this is instead of
    // guessing from transcript length. Every live rail already threads a
    // turnTrace, so no call site changes; traceless callers (headless replays)
    // stay on the legacy path.
    ...(options.turnTrace?.turnId ? { turnId: options.turnTrace.turnId } : {}),
    ...(turnTraceUpdateId
      ? {
          turnTraceUpdateId,
          turnTraceExpectedPreviousUpdateId:
            options.turnTraceExpectedPreviousUpdateId ?? null,
        }
      : {}),
    ...(options.rewind ? { rewind: options.rewind } : {}),
    ...(options.multiModel ? { multiModel: options.multiModel } : {}),
    ...(options.turnTrace ? {
      turnTrace: options.turnTrace.claudeInventory
        ? { ...options.turnTrace, claudeInventory: options.turnTrace.claudeInventory.source === "local"
          ? compactInventory(options.turnTrace.claudeInventory) : undefined }
        : options.turnTrace,
    } : {}),
    ...(options.turnLeaseOwnerToken
      ? { turnLeaseOwnerToken: options.turnLeaseOwnerToken }
      : {}),
    ...(options.harnessSessionCommit
      ? { harnessSessionCommit: options.harnessSessionCommit }
      : {}),
    ...(options.hostConfig ? { hostConfig: options.hostConfig } : {}),
    ...(options.toolSnapshot ? { toolSnapshot: options.toolSnapshot } : {}),
    ...(options.synthetic ? { synthetic: true } : {}),
    ...(options.personaId ? { personaId: options.personaId } : {}),
    ...(options.personaLabel ? { personaLabel: options.personaLabel } : {}),
    ...(options.personaRefId ? { personaRefId: options.personaRefId } : {}),
    ...(options.journeyRunId ? { journeyRunId: options.journeyRunId } : {}),
    ...(options.hostId ? { hostId: options.hostId } : {}),
    ...(options.targetId ? { targetId: options.targetId } : {}),
  });
  // AFTER serialization, on purpose. Every payload this body can carry —
  // messages, tool inputs, tool outputs, the assistant's own text, a nested
  // JSON string a tool returned — is inside these bytes by now, and the
  // scrubber searches both the raw and the JSON-escaped form of each value, so
  // a credential that was quoted or newline-bearing is found either way.
  //
  // Byte-identity across retries is preserved: the scrub is deterministic and
  // runs once, outside the retry loop, exactly like the stringify it follows.
  // `scrubSerializedJson`, not `scrubString`: this input is a JSON document, so
  // only the ESCAPED form of a value can appear in real content. Searching the
  // raw form here could match the document's own punctuation and produce
  // invalid JSON out of a payload that never held the secret.
  const scrubbed = options.secretScrubber
    ? options.secretScrubber.scrubSerializedJson(body)
    : body;
  // Optional evidence must not push a transcript past the ingest byte limit.
  if (options.turnTrace?.claudeInventory && Buffer.byteLength(scrubbed) > 5 * 1024 * 1024) {
    const turnTrace = { ...options.turnTrace, claudeInventory: undefined };
    return buildIngestBody({ ...options, turnTrace }, turnTraceUpdateId);
  }
  return scrubbed;
}

type IngestAttemptResult =
  /**
   * The backend answered definitively; stop here whatever the answer was.
   * `preview`/`error` ride along purely so the caller can log with the same
   * detail the pre-outcome implementation did.
   */
  | {
      kind: "settled";
      outcome: PersistChatOutcome;
      preview?: string;
      error?: Error;
    }
  /** Transient — worth another attempt if the budget allows. */
  | {
      kind: "transient";
      failureKind: PersistChatFailureKind;
      status?: number;
      commitDisposition?: PossibleIngestCommit;
      preview?: string;
      error?: Error;
    };

export async function attemptChatIngest(
  url: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
  signal?: AbortSignal,
  sign?: (url: string, authorization: string) => string | undefined,
): Promise<IngestAttemptResult> {
  const expectedReceipt = expectedTurnTraceReceipt(body);
  // A fresh controller per attempt. Reusing one across retries would poison
  // every later attempt: once aborted, an AbortSignal stays aborted, so retry 1
  // would fail instantly with the timeout that killed retry 0.
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  const proof = sign?.(url, headers.authorization ?? "");
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: proof ? { ...headers, [CLAUDE_PROOF]: proof } : headers,
      ...(proof ? { redirect: "error" } : {}),
      signal: signal ? AbortSignal.any([signal, controller.signal]) : controller.signal,
      body,
    });

    if (response.ok) {
      // The abort signal covers body streaming too, so a slow 2xx body can be
      // cut off by this attempt's timeout. That is a timeout worth retrying —
      // classifying it as a malformed response would burn the one signal that
      // says "try again" on a request that may well have committed.
      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch (error) {
        if (isAbortError(error)) {
          return { kind: "transient", failureKind: "timeout" };
        }
        parsed = undefined;
      }
      const turnTraceReceipt = matchingTurnTraceReceipt(parsed, expectedReceipt);
      if (expectedReceipt && !turnTraceReceipt) {
        return {
          kind: "transient",
          failureKind: "protocol_error",
          status: 200,
          commitDisposition: confirmsTranscriptCommit(parsed)
            ? "committed"
            : "unknown",
        };
      }
      return {
        kind: "settled",
        outcome: classifySuccessBody(parsed, turnTraceReceipt),
      };
    }

    if (response.status === 409) {
      let currentVersion: number | undefined;
      let isVersionConflict = false;
      try {
        const json = (await response.clone().json()) as {
          code?: string;
          error?: string;
          currentVersion?: number;
        };
        isVersionConflict =
          json?.error === "VERSION_CONFLICT" ||
          json?.code === "VERSION_CONFLICT";
        currentVersion =
          typeof json?.currentVersion === "number"
            ? json.currentVersion
            : undefined;
      } catch {
        // Fall through to the text probe below.
      }
      const preview = proof ? "" : await readResponsePreview(response);
      if (!isVersionConflict) {
        isVersionConflict = preview.includes("VERSION_CONFLICT");
      }
      if (isVersionConflict) {
        return {
          kind: "settled",
          outcome: { outcome: "conflict", currentVersion },
          preview,
        };
      }
      return {
        kind: "settled",
        outcome: {
          outcome: "failed",
          failureKind: "http_error",
          status: response.status,
        },
        preview,
      };
    }

    const preview = proof ? "" : await readResponsePreview(response);
    // 5xx is the server having a bad moment; a retry can genuinely succeed.
    // Every other status is a verdict about this request, and repeating it
    // would only burn the deadline.
    if (response.status >= 500) {
      return {
        kind: "transient",
        failureKind: "http_error",
        status: response.status,
        preview,
      };
    }
    return {
      kind: "settled",
      outcome: {
        outcome: "failed",
        failureKind: "http_error",
        status: response.status,
      },
      // A 4xx is the misconfiguration case where the body text is most useful;
      // it was already read above, so dropping it here would waste it.
      preview,
    };
  } catch (error) {
    return {
      kind: "transient",
      failureKind: isAbortError(error) ? "timeout" : "exception",
      ...(!proof && error instanceof Error && !isAbortError(error)
        ? { preview: sanitizeDiagnosticText(error.message), error }
        : {}),
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type SaveSkipReason = Extract<
  PersistChatOutcome,
  { outcome: "not-attempted" }
>["reason"];

/**
 * Where a chat turn's save goes, or why it would not be attempted, from what
 * is known before the turn runs; `persistChatSessionToConvex` answers
 * `not-attempted` for exactly these reasons. `authorized` is whether the turn
 * has an authorization source: the header itself is resolved after the turn,
 * so a save this clears can still fail.
 */
export function chatSaveTarget(input: {
  chatSessionId?: string;
  authorized: boolean;
}): { convexUrl: string } | { skipReason: SaveSkipReason } {
  const convexUrl = process.env.CONVEX_HTTP_URL;
  if (!convexUrl) return { skipReason: "no-convex-url" };
  if (!input.chatSessionId) return { skipReason: "no-session-id" };
  return input.authorized ? { convexUrl } : { skipReason: "no-auth" };
}

export async function persistChatSessionToConvex(
  options: PersistChatSessionOptions,
  c?: Context,
): Promise<PersistChatOutcome> {
  const outcome = await ingestChatSession(options, c);
  if (options.turnTrace?.finishReason === "interrupted" && options.turnTrace.turnId && options.retryOwner) {
    await completedTurnPersistence.rememberInterrupted({
      ...options.retryOwner, chatSessionId: options.chatSessionId, turnId: options.turnTrace.turnId,
    }, outcome, outcome.outcome === "failed" && outcome.retryHandle ? options.interruptedLease : undefined);
  }
  return outcome;
}

async function ingestChatSession(options: PersistChatSessionOptions, c?: Context): Promise<PersistChatOutcome> {
  const target = chatSaveTarget({
    chatSessionId: options.chatSessionId,
    // A failed authorization is a failed save, reported below.
    authorized: Boolean(options.authHeader || options.authorizationFailure),
  });
  if ("skipReason" in target) {
    return { outcome: "not-attempted", reason: target.skipReason };
  }
  const { convexUrl } = target;

  const perAttemptTimeoutMs = options.timeoutMs ?? DEFAULT_INGEST_TIMEOUT_MS;
  const deadline =
    Date.now() + Math.max(perAttemptTimeoutMs, INGEST_TOTAL_BUDGET_MS);
  const ingestHeaders: Record<string, string> = {
    "content-type": "application/json",
    ...(options.authHeader ? { authorization: options.authHeader } : {}),
    ...options.forwardHeaders,
    ...(options.swarmInputOrigins?.length ? serviceCredentialHeaders() : {}),
  };
  const turnTraceUpdateId =
    options.requireTraceReceipt && options.turnTrace
      ? createTurnTraceUpdateId()
      : undefined;
  let body: string;
  try {
    body = buildIngestBody(options, turnTraceUpdateId);
  } catch {
    return {
      outcome: "failed",
      failureKind: "exception",
      commitDisposition: "not-committed",
    };
  }
  const sign = options.claudeEvidence?.forSave(body);
  const refreshInterruptedAuthorization = options.turnTrace?.finishReason === "interrupted" &&
    options.refreshInterruptedAuthorization;
  const retain = async (outcome: PersistChatOutcome): Promise<PersistChatOutcome> => {
    if (outcome.outcome !== "failed" || !options.retryOwner || !options.turnTrace?.turnId) return outcome;
    if (!retryableIngest(outcome)) return outcome;
    if (refreshInterruptedAuthorization) {
      // A hosted browser's generation fetch is gone. Reauthorize the same owner
      // and replay only the already scrubbed, idempotent ingest on this replica.
      try {
        const authorization = await refreshInterruptedAuthorization();
        const retry = await attemptChatIngest(
          `${convexUrl}/ingest-chat`, { ...ingestHeaders, authorization }, body, perAttemptTimeoutMs, undefined, sign,
        );
        const earlierCommit = outcome.commitDisposition === "not-committed" ? undefined : outcome.commitDisposition;
        if (retry.kind === "settled") {
          const final = retry.outcome;
          if (final.outcome === "saved" || final.outcome === "duplicate" || final.outcome === "not-attempted") return final;
          if (final.outcome === "conflict") {
            logFailure({ failureKind: "version_conflict", status: 409, preview: retry.preview });
          } else if (final.outcome === "failed") {
            logFailure({ failureKind: final.failureKind, status: final.status, preview: retry.preview });
          }
          // A refusal only settles this attempt. A prior transport failure
          // can still have committed the transcript before losing its reply.
          const settled = earlierCommit ? { ...final, commitDisposition: earlierCommit } : final;
          if (settled.outcome !== "failed" || !retryableIngest(settled)) return settled;
          outcome = settled;
        } else {
          logFailure(retry);
          outcome = {
            outcome: "failed",
            failureKind: retry.failureKind,
            status: retry.status,
            commitDisposition: retry.commitDisposition === "committed" ? "committed" : earlierCommit ?? "unknown",
          };
        }
      } catch (error) {
        logger.warn("[chat-session-persistence] Interrupted save authorization unavailable", {
          errorName: error instanceof Error ? error.name : typeof error,
        });
      }
    }
    const retryHandle = completedTurnPersistence.register(options.retryOwner, body, options.chatSessionId, options.turnTrace.turnId, options.turnTrace.finishReason === "interrupted");
    return retryHandle ? { ...outcome, retryHandle, retryProjectId: options.retryOwner.projectId } : outcome;
  };

  if (options.authorizationFailure) return retain({ outcome: "failed", failureKind: "http_error", status: options.authorizationFailure.status });

  function logFailure(detail: {
    failureKind: PersistChatFailureKind | "version_conflict";
    status?: number;
    preview?: string;
    error?: Error;
  }) {
    const { failureKind, status, preview, error } = detail;
    if (c) {
      getRequestLogger(c, "utils.chat-ingestion").event(
        "chat.session.persist.failed",
        {
          failureKind,
          ...(status !== undefined ? { ingestStatusCode: status } : {}),
          ...(preview ? { responsePreview: preview } : {}),
          sourceType: options.sourceType,
          chatOrigin: options.origin,
        },
        error ? { error } : undefined,
      );
      return;
    }
    if (failureKind === "version_conflict") {
      logger.warn("[chat-session-persistence] Chat session version conflict", {
        status,
        responsePreview: preview,
      });
      return;
    }
    if (failureKind === "timeout") {
      logger.warn(
        "[chat-session-persistence] Timed out persisting chat session",
        { timeoutMs: perAttemptTimeoutMs },
      );
      return;
    }
    if (failureKind === "exception") {
      logger.warn("[chat-session-persistence] Error persisting chat session", {
        error: error ? error.message : preview,
      });
      return;
    }
    logger.warn(
      `[chat-session-persistence] Failed to persist chat session${
        status !== undefined ? ` (${status})` : ""
      }${preview ? `: ${preview}` : ""}`,
      { status, responsePreview: preview },
    );
  }

  let lastFailure: {
    failureKind: PersistChatFailureKind;
    status?: number;
    preview?: string;
    error?: Error;
  } = { failureKind: "exception" };
  let commitDisposition: PossibleIngestCommit | undefined;

  for (let attempt = 0; ; attempt += 1) {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;

    const result = await attemptChatIngest(
      `${convexUrl}/ingest-chat`,
      ingestHeaders,
      body,
      // Truncated rather than allowed to overrun: the caller may be holding a
      // stream open on this promise.
      Math.min(perAttemptTimeoutMs, remainingMs),
      undefined,
      sign,
    );

    if (result.kind === "settled") {
      const { outcome } = result;
      if (outcome.outcome === "conflict") {
        logFailure({
          failureKind: "version_conflict",
          status: 409,
          preview: result.preview,
        });
      } else if (outcome.outcome === "failed") {
        logFailure({
          failureKind: outcome.failureKind,
          status: outcome.status,
          preview: result.preview,
        });
      } else if (outcome.outcome === "skipped") {
        // Previously invisible: the backend decided this looked like a replay
        // and dropped it, and nobody was told. Its own event so the silent-drop
        // class is measurable rather than inferred.
        if (c) {
          getRequestLogger(c, "utils.chat-ingestion").event(
            "chat.session.persist.skipped",
            {
              sourceType: options.sourceType,
              chatOrigin: options.origin,
              hasTurnId: Boolean(options.turnTrace?.turnId),
            },
          );
        } else {
          logger.warn(
            "[chat-session-persistence] Ingest reported the turn as a replay and skipped it",
          );
        }
      }
      if (
        commitDisposition &&
        outcome.outcome !== "saved" &&
        outcome.outcome !== "duplicate" &&
        outcome.outcome !== "not-attempted"
      ) {
        if (refreshInterruptedAuthorization) {
          return retain({ ...outcome, commitDisposition });
        }
        return retain({
          outcome: "failed",
          failureKind:
            outcome.outcome === "failed"
              ? outcome.failureKind
              : outcome.outcome === "conflict"
                ? "http_error"
                : "protocol_error",
          ...(outcome.outcome === "failed" && outcome.status !== undefined
            ? { status: outcome.status }
            : outcome.outcome === "conflict"
              ? { status: 409 }
              : { status: 200 }),
          commitDisposition,
        });
      }
      return retain(outcome);
    }

    if (options.requireTraceReceipt || options.harnessSessionCommit || refreshInterruptedAuthorization) {
      commitDisposition =
        result.commitDisposition === "committed"
          ? "committed"
          : commitDisposition ?? "unknown";
    }

    // Keep the first attempt's diagnostics when a later one has none — a
    // retry that dies before reading a body would otherwise erase the only
    // description of what went wrong.
    lastFailure = {
      failureKind: result.failureKind,
      ...(result.status !== undefined ? { status: result.status } : {}),
      ...((result.preview ?? lastFailure.preview)
        ? { preview: result.preview ?? lastFailure.preview }
        : {}),
      ...((result.error ?? lastFailure.error)
        ? { error: result.error ?? lastFailure.error }
        : {}),
    };

    const backoffMs = INGEST_RETRY_DELAYS_MS[attempt];
    if (backoffMs === undefined) break;
    if (Date.now() + backoffMs >= deadline) break;
    await sleep(backoffMs);
  }

  logFailure(lastFailure);
  return retain({
    outcome: "failed",
    failureKind: lastFailure.failureKind,
    ...(lastFailure.status !== undefined ? { status: lastFailure.status } : {}),
    ...(commitDisposition ? { commitDisposition } : {}),
  });
}

/**
 * A writer that can carry a receipt. Structurally the RAW `createUIMessageStream`
 * writer — deliberately not the handlers' `safeWriter` wrappers, which are
 * flagged closed once the engine finishes and would swallow the part.
 */
type PersistReceiptWriter = { write: (chunk: UIMessageChunk) => void };

/**
 * Translate a persist outcome into the wire shape the client consumes.
 *
 * `not-attempted` returns null: nothing was tried, so there is nothing to
 * report, and emitting a receipt would make a client believe a save was
 * evaluated when it never happened.
 */
export function buildPersistReceiptData(
  outcome: PersistChatOutcome,
  context: { chatSessionId: string; turnId?: string },
): PersistReceiptData | null {
  if (outcome.outcome === "not-attempted") {
    return null;
  }
  const base = {
    chatSessionId: context.chatSessionId,
    ...(context.turnId ? { turnId: context.turnId } : {}),
  };
  switch (outcome.outcome) {
    case "saved":
    case "duplicate":
      return { outcome: outcome.outcome, ...base, version: outcome.version };
    case "skipped":
      return {
        outcome: "skipped",
        ...base,
        ...(outcome.version !== undefined ? { version: outcome.version } : {}),
      };
    case "conflict":
      return {
        outcome: "conflict",
        ...base,
        ...(outcome.currentVersion !== undefined
          ? { currentVersion: outcome.currentVersion }
          : {}),
      };
    case "failed":
      return {
        outcome: "failed",
        ...base,
        failureKind: outcome.failureKind,
        ...(outcome.retryHandle ? { retryHandle: outcome.retryHandle, retryProjectId: outcome.retryProjectId } : {}),
      };
  }
}

/**
 * Emit the persist receipt on a ui-sink rail.
 *
 * Adds no latency: the persist already gates the stream close on every live
 * rail, so by the time this runs the answer is known and the stream is still
 * open. Failures here are swallowed — an errored or already-closed stream must
 * not turn finalization into a rejected promise, and a missing receipt degrades
 * to the client's subscription-based fallback rather than breaking the turn.
 */
export function writePersistReceipt(
  writer: PersistReceiptWriter | undefined,
  outcome: PersistChatOutcome,
  context: { chatSessionId: string; turnId?: string },
): void {
  if (!writer) return;
  const data = buildPersistReceiptData(outcome, context);
  if (!data) return;
  try {
    writer.write({
      type: PERSIST_RECEIPT_PART_TYPE,
      data,
      transient: true,
    } as unknown as UIMessageChunk);
  } catch (error) {
    logger.warn("[chat-session-persistence] Failed to emit persist receipt", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

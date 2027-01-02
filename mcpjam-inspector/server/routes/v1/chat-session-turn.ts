import { approvalMessages, durableApprovalProxyError, readApiApproval, registerApiApprovals, verifyResumedCalls, type ApiApprovalResume } from "./chat-turn-approvals.js";
import { apiTurnFormOptions, readApiTurnInput, registerApiTurnInputs, type ApiInputResume } from "./chat-turn-inputs.js";
import { webmcpPolicyFromMcpProfile } from "../../utils/effective-auth.js";
import { canonicalJson } from "../../utils/tool-approval-token.js";
import { assertNativeDiscovery } from "../../utils/harness/native-discovery.js";
import { HOSTED_MODE } from "../../config.js";
import {
  appendBrowserRefusalContext,
  classifyBrowserRefusal,
  type BrowserRefusalReason,
  type BrowserSuppressionCode,
} from "../../utils/built-in-tools/browser-refusal.js";
import { buildSetupManifest } from "../../services/chat-turn/setup-manifest.js";
import {
  readChatCapabilities,
  resolveChatSessionEnvironment,
  unappliedBuiltInToolIds,
} from "./chat-session-environment.js";
import { type EarlyStart, startEarly, takeEarly } from "../../utils/early-start.js";
import { shareToolListing } from "../../utils/turn-tool-listing.js";
import { TurnResources } from "../../services/chat-turn/resources.js";
import {
  acquireOwnedPlaygroundHarnessBox,
  startPlaygroundBoxEarly,
} from "../../services/chat-turn/owned-playground-box.js";
import { readRuntimeModelChoice } from "../../utils/runtime-model-choice.js";
import { browserSessionPolicySchema } from "../../../shared/browser-session-policy";
import {
  browserFeatureUnavailable,
  getConversationBrowser,
  openConversationBrowser,
  provisionConversationBrowser,
  resolveTurnBrowserPolicy,
  SessionBrowserError,
  type ConversationBrowser,
} from "./chat-session-browser";
import { BrowserSessionService } from "../../services/browserd/session-service";
import {
  resolveHostTools,
  type BuiltInToolContext,
} from "../../utils/built-in-tools/registry";
import { createBrowserArtifactOutbox } from "../../services/browser-artifact-outbox";
import {
  wrapBrowserToolsForEvidence,
  redactBrowserEvidenceTree,
  type BrowserScreenshotEvidence,
} from "../../services/browser-tool-evidence";
/**
 * `POST /api/v1/chat-sessions/messages` — one agent Playground turn.
 *
 * Send a message, get back the assistant's reply PLUS everything a
 * participant in the conversation could not see: which tools the model
 * picked, the arguments it sent, what each server actually returned, how long
 * each call took, and the turn's token usage. Pass the returned `sessionId`
 * back to continue; omit it to start a new session.
 *
 * WHY NOT `/api/web/chat-v2`. That route already runs this loop, and it speaks
 * a streaming AI-SDK UI-message protocol with a Hono `Context` baked through
 * it. De-streaming it would fork the one handler the product's own Playground
 * depends on. Instead this clones the SYNCHRONOUS-JSON packaging that
 * `routes/v1/agent.ts` already proved (wall clock, per-org concurrency,
 * `runUnifiedAssistantTurn` with `streamSink: "none"`) and points it at the
 * caller's project servers with persistence ON.
 *
 * SPEND SAFETY IS THE DESIGN, not a mitigation. A synchronous endpoint that
 * spends money is exposed to the oldest failure in HTTP: the client times out,
 * retries, and pays twice. Three things stop that, in this order:
 *
 *   1. `idempotencyKey` is REQUIRED. Not optional-with-a-fallback like the
 *      agent route's — there is no legacy caller to preserve, and a spend
 *      endpoint that lets you skip the safety is a spend endpoint that will be
 *      called without it.
 *   2. A Convex TURN LEASE is claimed BEFORE any model call. Same key on a
 *      completed turn replays the answer instead of re-running it; a second
 *      concurrent turn on one session is refused rather than interleaved.
 *      Cross-replica by construction, because the hosted plane has no
 *      affinity and an in-process map would be decorative.
 *   3. The version-conflict 409 is the BACKSTOP, not the mechanism. It fires
 *      after the spend, which makes it a damage report; the lease is what
 *      prevents the damage.
 *
 * TOOL EFFECTS ARE A SEPARATE AXIS FROM SPEND. `toolMode` defaults to
 * `read_only`, which advertises only tools the server annotated
 * `readOnlyHint: true`. That hint is server-asserted — a server may mislabel a
 * mutating tool — so this is a policy the host applies, not a guarantee it can
 * verify, and the operation description says so. `auto` advertises everything
 * and may cause real side effects through arbitrary third-party tools.
 *
 * HOST TARGETING SAYS WHICH ENGINE RUNS. A turn may name a saved host — by
 * `hostId`, or implicitly through the environment that pins one — and the
 * server re-fetches that host's authoritative runtime config to decide between
 * MCPJam's emulated engine and a real agent harness. `harness`/`computer` are
 * never read from the request body. When a harness-declaring target cannot run
 * here the turn is REFUSED before it spends, never quietly downgraded, and
 * every response names the engine it ran on. See `chat-session-host-target.ts`
 * for the rules and why each refusal exists. `hostId` is per-turn and cannot
 * be pinned, so a continuation of a host-established session must re-send it —
 * omitting it is `HOST_TARGET_REQUIRED`, never a quiet fall back to emulated.
 *
 * CONFIG IS FIRST-TURN-ONLY. Model, target, system prompt and tool mode pin at
 * session creation and are stored in `resumeConfig`; a continuation that
 * resends any of them is refused with `CONFIG_ON_CONTINUATION` rather than
 * silently repinned. The backend enforces the same thing at the ingest
 * boundary (`preserveAgentResumePins`), which is the actual guarantee — this
 * check is the friendly error.
 */
import { skippedServerDetails } from "../../utils/server-refusal.js";
import {
  chatSendIdempotencyKey,
  markChatSendCompleted,
  markChatSendRejected,
  markChatSendSchemaRejected,
  markThrownChatSendRejection,
  recordChatSendIntent,
  recordUnreadableChatSend,
} from "../../utils/chat-send-telemetry.js";
import { emitPluginServersUnavailable } from "../../utils/plugin-server-isolation.js";
import { createHash, randomUUID } from "node:crypto";
import type { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { ConvexHttpClient } from "convex/browser";
import type { MCPClientManager } from "@mcpjam/sdk";
import {
  MODEL_REASONING_EFFORTS,
  type ModelReasoningEffort,
} from "@mcpjam/sdk";
import type { ModelMessage, ToolSet } from "ai";
import {
  MODEL_ID_PREFIX_TO_PROVIDER,
  runtimeChosenModelSentinelName,
  isRuntimeAccountModel,
} from "@/shared/model-provider";
import { isBedrockModelId, type ModelProvider } from "@/shared/types";
import { appliedToolApproval, engineApprovalMode } from "@/shared/tool-approval";
import { ErrorCode, WebRouteError, parseWithSchema } from "../web/errors.js";
import {
  aiRefusalRouteError,
  asAiRefusalRouteError,
  asHarnessAiRefusalRouteError,
} from "../../utils/ai-refusal-route-error.js";
import type { InfraFailureEvidence } from "../../utils/infra-failure-evidence.js";
import { createManualHostedConnection } from "../web/auth.js";
import { getConvexBearerForRequest } from "../../utils/v1-convex-token.js";
import { resolveMrtrAuthPrincipal } from "../../utils/mrtr-hosted-collector.js";
import { createApiTurnMrtrRegistration } from "../../utils/api-turn-mrtr-collector.js";
import { prepareChatV2 } from "../../utils/chat-v2-orchestration.js";
import { HarnessToolNameCollisionError } from "../../utils/harness/harness-tool-names.js";
import { resolveTurnRuntime } from "../../utils/resolve-turn-runtime.js";
import { withSelectionRouting } from "../../utils/selection-rail.js";
import { runUnifiedAssistantTurn } from "../../utils/turn-execution.js";
import { ChatTurnStop } from "../../utils/chat-turn-stop.js";
import { TurnTiming } from "../../utils/turn-timing.js";
import { harnessTurnEventSink } from "../../utils/harness/harness-turn-event.js";
import { resolveHostModelDefinition } from "../../utils/org-model-config.js";
import {
  assertChatHarnessSessionCommit,
  markUncommittedHarnessLaneUnknown,
  type HarnessSessionCommitPayload,
} from "../../utils/harness/harness-session-state.js";
import {
  persistChatSessionToConvex,
  type AgentTurnToolMode,
  type ResumeConfig,
} from "../../utils/chat-ingestion.js";
import { logger } from "../../utils/logger.js";
import { markRuntimeSecretsDelivered } from "../../utils/harness/runtime-secrets.js";
import { resolveBrowserSecrets } from "../../utils/secrets/browser-secrets.js";
import { environmentTurnSkills } from "../../services/environments/live-turn-skills.js";
import {
  admitPresentedTools,
  noScreenPresentation,
  presentsClient,
} from "../../services/no-screen-presentation.js";
import type { BoxSkillsResult } from "../../utils/harness/box-skills-writer.js";
import {
  reportBoxSkillsDelivered,
  reportSkillsDelivered,
} from "../../services/environments/skills-delivered-event.js";
import { captureServerEvent } from "../../utils/analytics.js";
import { resolveWebAuthorizedHarnessStrategy } from "../../utils/harness/harness-proxy-strategy.js";
import { admitWarmChatManager } from "../../utils/harness/warm-approval-binding.js";
import { harnessApiWarmEnabled } from "../../utils/harness/harness-flags.js";
import {
  describePlaygroundBoxRefusal,
  playgroundCredentialRefusal,
  playgroundHarnessBoxUnavailableReason,
  type PlaygroundBoxReason,
} from "../../utils/harness/playground-box.js";
import { configuredHarnessMcpDelivery } from "../../utils/harness/harness-mcp-plan.js";
import {
  getHarnessAdapter,
  harnessUsesExternalAccount,
  supportsDurableApiApprovals,
  supportsDurableManagedToolResults,
} from "../../utils/harness/registry.js";
import type { HarnessBox } from "../../utils/harness/harness-box.js";
import { ApiFormCommitUnconfirmedError } from "../../utils/harness/harness-session-state.js";
import { reportRouteFailure } from "../../utils/route-error-report.js";
import {
  assertHarnessDispatchable,
  engineLabel,
  hostChoosesModel,
  hostRoutingSelectionForModel,
  hostSelectionForModel,
  resolveChatSessionEngine,
  toolModeHarnessPolicy,
  type ChatSessionEngine,
} from "./chat-session-host-target.js";
import { v1Error, v1Resource } from "./envelope.js";
import { nativeHarnessRefusalDetails } from "./native-harness-refusal.js";
import { readJsonObjectBody } from "./adapter.js";
import {
  chatSessionClient,
  loadResumeHistory,
  resolveScopedSession,
  type SessionRow,
} from "./chat-sessions.js";
import { joinToolCalls } from "./chat-session-payloads.js";
import { publicArtifactLink } from "./artifact-links.js";
import { ranTurnSelection } from "../../utils/session-model-selection";

// ── Caps ────────────────────────────────────────────────────────────────────

const MAX_MESSAGE_CHARS = 8_000;
const MAX_MESSAGE_BYTES = 8_192;
const MAX_STEPS_CEILING = 16;
const DEFAULT_MAX_STEPS = 8;
/** Same wall clock as `/v1/projects/:id/agent`, for the same reason. */
const TURN_WALL_CLOCK_MS = 90_000;
/** In-process per-org concurrent-turn cap (same shape as the agent route's). */
const MAX_CONCURRENT_TURNS_PER_ORG = 4;
/** Connect budget for the target's MCP servers, inside the turn wall clock. */
const CONNECT_TIMEOUT_MS = 30_000;
/**
 * Enumeration budget, the peer of {@link CONNECT_TIMEOUT_MS}.
 *
 * Connecting was bounded; listing was not. A server that answers `initialize`
 * and then never answers `tools/list` is not hypothetical — it is how a
 * half-healthy server usually presents — and it left the turn hanging on an
 * unbounded promise. `TURN_WALL_CLOCK_MS` could not save it: that abort signal
 * is never handed to `getTools`, so nothing in-process observed the stall. The
 * request eventually died at the edge proxy instead, which returns a 502 with
 * NO body, so the SDK could only report `Request to … failed (502)` — no code,
 * no message, nothing naming the server that hung.
 *
 * With a budget the same stall becomes this route's own 502, carrying
 * `SERVER_UNREACHABLE` and a message that says what timed out. Sized to match
 * the connect budget, so connect + list still sit well inside the wall clock.
 */
const LIST_TOOLS_TIMEOUT_MS = 30_000;

// ── Request contract ────────────────────────────────────────────────────────

/**
 * Fields that CONFIGURE a session, as opposed to advancing it.
 *
 * Named as a list rather than checked field-by-field so the
 * `CONFIG_ON_CONTINUATION` refusal can NAME what the caller sent — an error
 * that says "you may not send config" without saying which key it saw is an
 * error the caller has to bisect.
 *
 * WHAT IS *NOT* HERE IS THE INTERESTING PART. `allowedServerIds`,
 * `allowedTools`, `maxToolCalls` and `maxSteps` are PER-TURN bounds, accepted
 * on every turn and applied to that turn only.
 *
 * They started out on this list and had to come off, because being here made
 * them worse than useless: a first turn could narrow to two tools, every
 * continuation would be REFUSED for re-sending the narrowing, and the turn
 * would then run against the full set. The restriction silently evaporated on
 * turn two while the API insisted the caller must not restate it.
 *
 * Persisting them instead is not available: the backend's ingest boundary
 * projects `resumeConfig` through an allowlist, and only `modelId`,
 * `toolMode`, `environmentId` and `serverIds` are agent pins. A field added
 * here that the boundary does not carry validates, returns 200, and is
 * dropped — so the honest option is the explicit one. `toolMode` remains the
 * pinned CEILING; these narrow within it, per turn, and the response reports
 * `advertisedToolCount`/`excludedToolCount` so the effective surface is never
 * a guess.
 */
const CONFIG_FIELDS = [
  "modelId",
  "environmentId",
  "serverIds",
  "systemPrompt",
  // Pinned, and it genuinely persists: `temperature` is carried by the ingest
  // boundary's `resumeConfig` projection, so a continuation reloads the
  // session's own value instead of silently reverting to the model default.
  "temperature",
  // Pinned like `temperature`: the first turn's effort is recorded in the
  // session's `resumeConfig` (which the ingest boundary carries), so a
  // continuation reloads it and a restated one is refused.
  "reasoningEffort",
  "toolMode",
] as const;

const turnSchema = z
  .strictObject({
    projectId: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
    /**
     * A STABLE identity for the triggering intent — not a fresh uuid per HTTP
     * attempt. A per-attempt key deduplicates nothing: the lease would see a
     * new key on the retry and run (and bill) the turn a second time.
     */
    idempotencyKey: chatSendIdempotencyKey,
    message: z
      .string()
      .min(1)
      .max(MAX_MESSAGE_CHARS)
      // Bytes too — a char-only cap is ~4x bypassable with multibyte text,
      // and this cap is a spend cap.
      .refine(
        (value) => Buffer.byteLength(value, "utf8") <= MAX_MESSAGE_BYTES,
        {
          message: `message exceeds ${MAX_MESSAGE_BYTES} bytes`,
        },
      ),
    modelId: z.string().min(1).optional(),
    /**
     * The saved host (client) this turn executes AS — an opaque pointer, and
     * the ONLY way this surface learns which engine to run.
     *
     * The server re-fetches the host's authoritative runtime config by this id
     * and reads `harness` / `computer` from there. Neither is accepted from
     * the body: this is a `strictObject`, so a body carrying `harness` is a
     * 400 rather than a hint the route might honour.
     *
     * DELIBERATELY NOT IN {@link CONFIG_FIELDS}, and therefore not pinned. The
     * backend's ingest boundary projects `resumeConfig` through
     * `AGENT_RESUME_PIN_KEYS`, which does not carry a host — a `hostId` added
     * there would validate, return 200 and be dropped, so pinning it would
     * refuse every continuation for restating a pin that never persisted. It
     * is per-turn for exactly the reason `allowedServerIds` is: re-send it on
     * every turn you want it applied to.
     *
     * A continuation of a HOST-ESTABLISHED session (one that named a host and
     * nothing else) that omits it is REFUSED — `HOST_TARGET_REQUIRED`, before
     * the lease — rather than run on the emulated engine. Not pinnable is not
     * the same as not required, and a per-turn field that silently changes the
     * ENGINE when forgotten is the one shape this surface must not have.
     * Making it durable is a backend change: `AGENT_RESUME_PIN_KEYS` and the
     * ingest projection would both have to carry a host.
     *
     * An ENVIRONMENT target needs none of this: it resolves its own host
     * server-side on every turn, including continuations, because
     * `environmentId` IS a pin.
     */
    browser: z
      .strictObject({
        policy: browserSessionPolicySchema.optional(),
        profileId: z.string().min(1).optional(),
      })
      .optional(),
    hostId: z.string().min(1).optional(),
    environmentId: z.string().min(1).optional(),
    serverIds: z.array(z.string().min(1)).max(20).optional(),
    systemPrompt: z.string().max(8_000).optional(),
    temperature: z.number().min(0).max(2).optional(),
    /**
     * Reasoning effort for the session, pinned on the FIRST turn like
     * `temperature` (a continuation reloads it; restating one is refused). It
     * wins over the effort a `hostId`'s saved selection carries, and is
     * applied or refused by the rail the model runs on, never dropped.
     * Sending one also drops the temperature the model would otherwise run
     * at, so an explicit `temperature` beside it is refused.
     */
    reasoningEffort: z.enum(MODEL_REASONING_EFFORTS).optional(),
    maxSteps: z.number().int().min(1).max(MAX_STEPS_CEILING).optional(),
    toolMode: z.enum(["read_only", "auto"]).optional(),
    interactionMode: z.literal("durable").optional(),
    allowedServerIds: z.array(z.string().min(1)).max(20).optional(),
    allowedTools: z.array(z.string().min(1)).max(100).optional(),
    maxToolCalls: z.number().int().min(0).max(MAX_STEPS_CEILING).optional(),
  })
  .refine((value) => !(value.environmentId && value.serverIds), {
    message:
      "Pass at most one of environmentId or serverIds — an environment already resolves its own servers.",
  })
  .refine(
    (value) =>
      !(value.reasoningEffort !== undefined && value.temperature !== undefined),
    {
      message:
        "Pass at most one of reasoningEffort or temperature — a reasoning effort replaces the sampling temperature.",
    },
  );

type TurnBody = z.infer<typeof turnSchema>;

// ── In-process concurrency ──────────────────────────────────────────────────

const activeTurnsByOrg = new Map<string, number>();

function acquireTurnSlot(key: string): boolean {
  const active = activeTurnsByOrg.get(key) ?? 0;
  if (active >= MAX_CONCURRENT_TURNS_PER_ORG) return false;
  activeTurnsByOrg.set(key, active + 1);
  return true;
}

function releaseTurnSlot(key: string): void {
  const active = activeTurnsByOrg.get(key) ?? 0;
  if (active <= 1) activeTurnsByOrg.delete(key);
  else activeTurnsByOrg.set(key, active - 1);
}

// ── Model resolution ────────────────────────────────────────────────────────

/**
 * Reject a model id whose provider we would have to GUESS.
 *
 * `classifyModelIdProvider` is total: anything it cannot place falls through
 * to `ollama`, which is correct for the Playground (bare ids are how Ollama
 * BYOK models are stored) and wrong for a public API. A caller who sends
 * `"claude-sonnet-5"` means the hosted Anthropic model; resolving that to a
 * local Ollama model the org may not even have configured spends against the
 * wrong rail and answers with the wrong model — silently.
 *
 * So this surface takes only ids whose provider is EXPLICIT: a recognized
 * `<prefix>/` (every hosted catalog id has one), a `custom:<slug>:` org
 * provider, or a Bedrock-shaped id. An Ollama model is still reachable — as
 * `ollama/<model>`, spelled out.
 */
function assertUnambiguousModelId(
  modelId: string,
  runtimeChoosesModel = false,
): void {
  const id = modelId.trim();
  // A RUNTIME-CHOSEN SENTINEL is unambiguous, and it runs only as the model of
  // a client whose harness picks it (`hostChoosesModel`): a Cursor CLI client's
  // own model, which a caller gets by omitting modelId. A body's model is
  // checked before any client is resolved, so a sentinel there is refused.
  //
  // Refused at this line, and not one line later, on purpose: everything below
  // is downstream of `claimTurnLease`, which CREATES the `chatSessions` row
  // (`newSession: { projectId }`) before the model is resolved. A turn that
  // dies after the claim leaves a session row whose `modelId` was never
  // written — blank in the sessions list, a session that looks like it ran on
  // nothing. Failing before the claim means no row is minted at all.
  //
  // The sentinel is deliberately NOT rewritten into some real model: the whole
  // point of it is that the model is unknown to MCPJam.
  const sentinelName = runtimeChosenModelSentinelName(id);
  if (isRuntimeAccountModel(id)) {
    if (runtimeChoosesModel) return;
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      `modelId "${modelId}" (${sentinelName ?? "Cursor account"}) runs only as a Cursor CLI client's own model. Target that client without modelId, or send a provider-prefixed model id.`,
      { reason: "MODEL_NOT_RUNNABLE" },
    );
  }
  if (id.startsWith("custom:") || isBedrockModelId(id)) return;
  const slashIdx = id.indexOf("/");
  if (
    slashIdx > 0 &&
    Object.prototype.hasOwnProperty.call(
      MODEL_ID_PREFIX_TO_PROVIDER,
      id.slice(0, slashIdx),
    )
  ) {
    return;
  }
  throw new WebRouteError(
    400,
    ErrorCode.VALIDATION_ERROR,
    `modelId "${modelId}" does not name a provider, so it cannot be resolved unambiguously. Use a provider-prefixed id such as "anthropic/claude-sonnet-5", a "custom:<provider>:<model>" org model, or a Bedrock inference-profile id.`,
    { reason: "MODEL_AMBIGUOUS" },
  );
}

/** The provider half of the public `model` field. */
function providerOf(modelId: string): ModelProvider | "unknown" {
  const slashIdx = modelId.indexOf("/");
  if (slashIdx > 0) {
    const prefix = modelId.slice(0, slashIdx);
    if (
      Object.prototype.hasOwnProperty.call(MODEL_ID_PREFIX_TO_PROVIDER, prefix)
    ) {
      return MODEL_ID_PREFIX_TO_PROVIDER[prefix]!;
    }
  }
  if (modelId.startsWith("custom:")) return "custom";
  if (isBedrockModelId(modelId)) return "bedrock";
  return "unknown";
}

// ── Turn lease ──────────────────────────────────────────────────────────────

type LeaseResult =
  | {
      status: "claimed";
      executionOwnerToken?: string;
      turnId: string;
      leasedUntil: number;
      sessionId?: string;
    }
  | { status: "paused"; turnId: string; sessionId?: string }
  | { status: "in_progress"; retryAfterMs: number }
  | {
      status: "completed" | "unknown" | "failed";
      turnId: string;
      sessionId?: string;
    }
  | { status: "conflict"; reason: string };

async function claimTurnLease(
  client: ConvexHttpClient,
  args: {
    idempotencyKey: string;
    sessionId?: string;
    projectId?: string;
    requestFingerprint?: string;
    interactiveApproval?: boolean;
  },
): Promise<LeaseResult> {
  return (await client.mutation(
    "chatSessions:claimTurnLease" as never,
    {
      idempotencyKey: args.idempotencyKey,
      ...(args.interactiveApproval ? {interactiveApproval: true} : {}),
      ...(args.requestFingerprint
        ? { requestFingerprint: args.requestFingerprint }
        : {}),
      ...(args.sessionId
        ? { sessionId: args.sessionId }
        : { newSession: { projectId: args.projectId } }),
    } as never,
  )) as LeaseResult;
}

/**
 * Drop a lease we claimed but never completed.
 *
 * Called from `finally` on every path that did not persist. Without it a turn
 * that dies between the claim and the ingest — a model error two seconds in —
 * leaves the session locked for the lease's full TTL, and the caller's honest
 * retry with a NEW key is refused as `TURN_IN_PROGRESS` for three minutes.
 * That is a self-inflicted outage on the failure path, which is the path that
 * most needs to stay usable.
 *
 * Best-effort by construction: a failed release is logged, never thrown. The
 * TTL is the backstop, and turning a released-lease hiccup into a 500 would
 * discard a turn's real answer.
 */
async function releaseTurnLease(
  client: ConvexHttpClient,
  turnId: string,
  executionOwnerToken?: string,
): Promise<void> {
  try {
    await client.mutation(
      "chatSessions:releaseTurnLease" as never,
      {
        turnId,
        ...(executionOwnerToken ? { executionOwnerToken } : {}),
      } as never,
    );
  } catch (error) {
    logger.warn("[v1/chat-sessions] turn lease release failed", {
      turnId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

// ── Tool policy ─────────────────────────────────────────────────────────────

/**
 * Turn the caller's tool policy into the exclusion list `prepareChatV2` takes.
 *
 * `prepareChatV2` filters by NAME, so this asks the manager for the live tool
 * list (which carries `annotations`) and computes the complement. Doing it
 * this way rather than post-filtering the prepared `ToolSet` matters: the
 * model must never SEE a tool it is not allowed to call. A tool advertised and
 * then rejected at dispatch still costs prompt tokens, still shapes the
 * model's plan, and still produces a turn that reads as a refusal rather than
 * a capability boundary.
 */
/**
 * `manager.getTools`, but it cannot hang forever.
 *
 * Rejects rather than degrading to "no tools": the caller turns any failure
 * into a 502, and that fail-closed choice is deliberate — a target we cannot
 * enumerate is a target we cannot apply `read_only` to, and answering with an
 * empty exclusion list would advertise everything.
 */
async function listToolsWithinBudget(
  manager: MCPClientManager,
  serverIds: string[],
): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      manager.getTools(serverIds),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              `the server did not answer tools/list within ${LIST_TOOLS_TIMEOUT_MS}ms`,
            ),
          );
        }, LIST_TOOLS_TIMEOUT_MS);
      }),
    ]);
  } finally {
    // The loser of the race is abandoned, not cancelled — leaving the timer
    // live would hold the event loop open for the rest of the budget on every
    // healthy turn.
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Evidence failures must not prevent lease or desktop cleanup. */
async function flushBrowserEvidence(outbox: ReturnType<typeof createBrowserArtifactOutbox>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([outbox.flush(), new Promise<void>(resolve => { timer = setTimeout(resolve, 10_000); timer.unref?.(); })]);
  } catch (error) {
    logger.warn("[v1/chat-sessions] Browser evidence remains pending", { error: error instanceof Error ? error.message : String(error) });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function computeExcludedToolNames(
  manager: MCPClientManager,
  serverIds: string[],
  policy: {
    toolMode: AgentTurnToolMode;
    allowedTools?: string[];
    /** `maxToolCalls: 0` — advertise nothing at all. */
    excludeAll?: true;
    onUnavailable?: (serverId: string, error: unknown) => void;
  },
): Promise<{
  excluded: string[];
  advertised: number;
  /** Each server's listing, when the servers were listed one by one. */
  listed?: Array<{ serverId: string; tools: ListedTool[] }>;
}> {
  let tools: ListedTool[];
  let listed: Array<{ serverId: string; tools: ListedTool[] }> | undefined;
  try {
    if (policy.onUnavailable) {
      listed = await Promise.all(serverIds.map(async (serverId) => {
        try {
          return { serverId, tools: (await listToolsWithinBudget(manager, [serverId])) as ListedTool[] };
        } catch (error) {
          // Omit this server; the response reports its failure below.
          if (error instanceof WebRouteError && error.code === ErrorCode.INTERNAL_ERROR) throw error;
          policy.onUnavailable?.(serverId, error);
          return { serverId, tools: [] };
        }
      }));
      tools = listed.flatMap((entry) => entry.tools);
    } else tools = (await listToolsWithinBudget(manager, serverIds)) as ListedTool[];
  } catch (error) {
    if (error instanceof WebRouteError && error.code === ErrorCode.INTERNAL_ERROR) throw error;
    // A target we cannot enumerate is a target we cannot apply a tool policy
    // to. Failing OPEN here would advertise every tool on a `read_only` turn,
    // which is precisely the outcome the mode exists to prevent.
    throw new WebRouteError(
      502,
      ErrorCode.SERVER_UNREACHABLE,
      `Could not list the target's tools, so the ${
        policy.toolMode
      } tool policy cannot be applied: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
  const allowSet = policy.allowedTools
    ? new Set(policy.allowedTools)
    : undefined;
  const excluded: string[] = [];
  let advertised = 0;
  for (const tool of tools) {
    const name = typeof tool?.name === "string" ? tool.name : undefined;
    if (!name) continue;
    if (policy.excludeAll) {
      excluded.push(name);
      continue;
    }
    const readOnly = tool.annotations?.readOnlyHint === true;
    // An UNANNOTATED tool is excluded under `read_only`. The MCP default for
    // an absent `readOnlyHint` is "assume it mutates", and treating silence as
    // consent would make the mode meaningless against exactly the servers
    // least likely to have thought about annotations.
    const blockedByMode = policy.toolMode === "read_only" && !readOnly;
    const blockedByAllowlist = allowSet !== undefined && !allowSet.has(name);
    if (blockedByMode || blockedByAllowlist) excluded.push(name);
    else advertised += 1;
  }
  return { excluded, advertised, ...(listed ? { listed } : {}) };
}

type ListedTool = { name?: string; annotations?: { readOnlyHint?: unknown } };

/**
 * Narrow a resolved target by `allowedServerIds`, keeping names paired.
 *
 * Extracted because BOTH of its rules were got wrong inline, in ways nothing
 * would have caught: an empty allowlist read as "no filter" (running against
 * every server the caller had just tried to exclude), and ids filtered while
 * the original name array rode along, which relabels every server after the
 * first gap because the connection layer pairs them positionally.
 */
function narrowTarget(
  target: { serverIds: string[]; serverNames?: string[] },
  allowed: string[] | undefined,
): { selected: Array<{ id: string; name?: string }>; names?: string[] } {
  const selected = target.serverIds
    .map((id, index) => ({ id, name: target.serverNames?.[index] }))
    .filter((entry) => allowed === undefined || allowed.includes(entry.id));
  const names = selected.every((entry) => typeof entry.name === "string")
    ? selected.map((entry) => entry.name as string)
    : undefined;
  return { selected, ...(names ? { names } : {}) };
}

/**
 * serverId → user-assigned name, for namespacing SEP-2640 server-skill refs.
 *
 * Keyed by id rather than positional like `narrowTarget`'s `names`, so a
 * half-populated name array cannot misalign anything: an entry with no name is
 * simply absent, and `prepareChatV2` falls back to the server id for it. That
 * fallback is safe but ugly — the id is host-assigned, which is the property
 * that matters (a server must never get to choose the namespace its own skills
 * are addressed under, so `serverInfo.name` is never a candidate) — it just
 * reads as `p176vpy…/run-evals` instead of `mcpjam-staging-skills/run-evals`
 * in the prompt's skill list and in the origin banner on loaded skill content,
 * both of which the model and the user see.
 *
 * Returns `undefined` when nothing is labelled, so the call site can keep to
 * the spread-only-when-present convention the rest of the options use.
 */
function serverLabelsFor(
  selected: ReadonlyArray<{ id: string; name?: string }>,
): Record<string, string> | undefined {
  const labels: Record<string, string> = {};
  for (const entry of selected) {
    if (typeof entry.name === "string" && entry.name.length > 0) {
      labels[entry.id] = entry.name;
    }
  }
  return Object.keys(labels).length > 0 ? labels : undefined;
}

/** The two equivalent ways a caller says "run this turn with no tools". */
function wantsNoTools(body: {
  maxToolCalls?: number;
  allowedTools?: string[];
}): boolean {
  return body.maxToolCalls === 0 || body.allowedTools?.length === 0;
}

/**
 * Should a claimed lease be handed back when this turn ends?
 *
 * The three-way distinction IS the idempotency guarantee, so it is stated
 * once, here, rather than inlined in a `finally` where the reasoning would be
 * invisible:
 *
 *   - SETTLED — the ingest completed the lease inside its own mutation. There
 *     is nothing to release.
 *   - SPENT (`modelCallStarted`) — the engine was entered, so money may be
 *     gone and tools may have run against the caller's servers. Releasing here
 *     would free the required-and-stable idempotencyKey to claim a fresh lease
 *     and re-run all of it, which is precisely what the lease exists to
 *     prevent. These keep the lease and let the TTL expire it, so a retry
 *     inside the window is refused rather than re-charged.
 *   - NEITHER — the turn died before any model call (bad target, dead server,
 *     unresolvable model). Release: the caller's retry should run, and holding
 *     the session locked for the full TTL would be a self-inflicted outage on
 *     the failure path that most needs to stay usable.
 */
function shouldReleaseLease(state: {
  leaseTurnId: string | undefined;
  leaseSettled: boolean;
  modelCallStarted: boolean;
}): boolean {
  return Boolean(
    state.leaseTurnId && !state.leaseSettled && !state.modelCallStarted,
  );
}

/**
 * Wrap every executable tool so the turn cannot exceed `maxToolCalls`.
 *
 * ENFORCED AT DISPATCH, not by bounding steps. The engine may emit several
 * tool calls in ONE step, so a step budget is an upper bound on round trips
 * and not on calls — a caller who asked for at most two could get five. The
 * counter here is shared across every tool in the set, so the cap is on the
 * TURN's calls rather than per tool.
 *
 * Over the cap the tool RETURNS an error rather than throwing. A throw would
 * surface as an engine failure and lose the turn's answer; a returned error
 * tells the model, in the place it already reads tool failures, that it has
 * spent its budget and should answer with what it has.
 *
 * Entries with no `execute` are passed through untouched: those are
 * client-fulfilled tools the server never dispatches, so there is nothing here
 * to count, and wrapping one would invent an `execute` the engine's
 * no-execute gates depend on being absent.
 */
function capToolCalls(tools: ToolSet, maxToolCalls: number): ToolSet {
  let used = 0;
  const capped: ToolSet = {};
  for (const [name, entry] of Object.entries(tools)) {
    const execute = (entry as { execute?: unknown }).execute;
    if (typeof execute !== "function") {
      capped[name] = entry;
      continue;
    }
    capped[name] = {
      ...entry,
      execute: async (...args: unknown[]) => {
        if (used >= maxToolCalls) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `This turn's tool-call budget (maxToolCalls: ${maxToolCalls}) is exhausted. Answer with what you already have; do not call more tools.`,
              },
            ],
          };
        }
        // Counted BEFORE awaiting, so concurrent parallel calls in one step
        // cannot all observe the pre-call count and slip past together.
        used += 1;
        return (execute as (...a: unknown[]) => unknown)(...args);
      },
    } as ToolSet[string];
  }
  return capped;
}

// ── The route ───────────────────────────────────────────────────────────────

export function registerChatSessionTurnRoute(router: Hono): void {
  router.post("/chat-sessions/messages", (c) =>
    handleTurn(c).catch((error: unknown) => {
      markThrownChatSendRejection(c, error);
      throw error;
    }),
  );
  registerApiApprovals(router, handleTurn);
  registerApiTurnInputs(router, (c, resume) => handleTurn(c, undefined, resume));
}

async function handleTurn(c: Context, resumeApproval?: ApiApprovalResume, resumeInput?: ApiInputResume): Promise<Response> {
  const savedTurn = resumeApproval ?? resumeInput;
  // The recorder the browser routes start with: a harness turn's first text
  // and closing event, timed from the start of the request.
  const timing = new TurnTiming({
    harnessTurnEvent: harnessTurnEventSink(c, "api"),
  });
  // Graceful degradation on OSS/self-hosted installs: the hosted engine, the
  // delegated-token mint and the lease all require the backend wiring.
  if (!process.env.CONVEX_HTTP_URL || !process.env.CONVEX_URL) {
    return v1Error(
      c,
      "FEATURE_NOT_SUPPORTED",
      "Agent Playground turns require a hosted MCPJam deployment.",
    );
  }

  let input: unknown;
  if (savedTurn) input = JSON.parse(savedTurn.resumeRequestJson);
  else {
    try {
      input = await readJsonObjectBody(c);
    } catch (error) {
      recordUnreadableChatSend(c);
      throw error;
    }
  }
  recordChatSendIntent(c, input);
  let body: TurnBody;
  try {
    body = parseWithSchema(turnSchema, input);
  } catch (error) {
    markChatSendSchemaRejected(c, turnSchema, input);
    throw error;
  }
  const interactive = body.interactionMode === "durable";
  if (interactive && (!body.hostId || body.browser || body.environmentId || c.get("authMethod") !== "workos_api_key"))
    return v1Error(c, "FEATURE_NOT_SUPPORTED", "Durable tool approvals require a saved hosted client and its project API key.");
  if (!body.sessionId && body.modelId) assertUnambiguousModelId(body.modelId);
  if (
    !body.sessionId && !body.environmentId &&
    body.serverIds === undefined && !body.hostId
  ) {
    markChatSendRejected(c, "first_turn_target_required");
    throw new WebRouteError(
      400,
      ErrorCode.VALIDATION_ERROR,
      "A first turn must name its target: pass environmentId, serverIds, or hostId.",
    );
  }

  const client = await chatSessionClient(c);
  const authHeader = `Bearer ${await getConvexBearerForRequest(c)}`;

  // --- Resolve the session's identity and pinned config --------------------
  let existing: SessionRow | undefined;
  let projectId: string;
  let runtimeChatSessionId: string;
  let priorMessages: ModelMessage[] = [];
  /** A continuation's stored transcript, read beside the lease claim. */
  let history: EarlyStart<ModelMessage[]> | undefined;
  let expectedVersion: number | undefined;
  let pins: {
    modelId: string;
    toolMode: AgentTurnToolMode;
    systemPrompt?: string;
    temperature?: number;
    environmentId?: string;
    serverIds?: string[];
  };
  // The session's pinned effort: the first turn's top-level field, reloaded
  // from `resumeConfig` on a continuation. Kept out of `pins`, which is sent
  // to the lease/ingest calls whose agent-pin projection does not carry it;
  // the full `resumeConfig` persisted at the end does.
  let pinnedReasoningEffort: ModelReasoningEffort | undefined;

  const effectiveSessionId = savedTurn?.sessionId ?? body.sessionId;
  if (effectiveSessionId) {
    existing = await resolveScopedSession(
      client,
      effectiveSessionId,
      body.projectId,
    );
    const configuring = existing.apiConfigState === "unconfigured";
    const sent = CONFIG_FIELDS.filter((field) => body[field] !== undefined);
    if (sent.length > 0 && !configuring && !savedTurn) {
      markChatSendRejected(c, "config_on_continuation");
      return v1Error(
        c,
        "VALIDATION_ERROR",
        `A continuation cannot change how the session is configured. Remove: ${sent.join(
          ", ",
        )}. Start a new session to use different settings.`,
        { reason: "CONFIG_ON_CONTINUATION", fields: sent },
      );
    }

    // Only sessions this surface created may be continued through it. A
    // human's live Playground session is being written by a browser holding
    // its own version counter; appending to it from an API would interleave
    // two writers on one transcript, and the human would watch a turn they
    // did not send appear in their tab.
    if (existing.origin !== "api") {
      return v1Error(
        c,
        "CONFLICT",
        "This session was not created through the API, so it cannot be continued here. Start a new session instead.",
        { reason: "CONTINUATION_NOT_ALLOWED", origin: existing.origin ?? null },
      );
    }
    if (configuring && body.modelId) assertUnambiguousModelId(body.modelId);
    const runtimeId = existing.chatSessionId;
    const resume = configuring
      ? {
          modelId: body.modelId,
          toolMode: body.toolMode ?? "read_only",
          systemPrompt: body.systemPrompt,
          temperature: body.temperature,
          environmentId: body.environmentId,
          serverIds: body.serverIds,
        }
      : existing.resumeConfig;
    if (!runtimeId || !resume || (!configuring && !resume.modelId)) {
      // An `api` session that lost its pins cannot be continued deterministically
      // — we would have to invent a model. Say so rather than pick one.
      return v1Error(
        c,
        "CONFLICT",
        "This session is missing the configuration pinned at its first turn, so it cannot be continued. Start a new session.",
        { reason: "CONTINUATION_NOT_ALLOWED" },
      );
    }
    projectId = String(existing.projectId ?? "");
    if (!projectId) {
      return v1Error(
        c,
        "CONFLICT",
        "This session is not attached to a project, so it cannot be continued.",
        { reason: "CONTINUATION_NOT_ALLOWED" },
      );
    }
    runtimeChatSessionId = runtimeId;
    expectedVersion = existing.version;
    pinnedReasoningEffort = configuring
      ? body.reasoningEffort
      : (existing.resumeConfig?.reasoningEffort ?? undefined);
    pins = {
      modelId: resume?.modelId ?? "",
      toolMode: resume.toolMode ?? "read_only",
      ...(resume.systemPrompt ? { systemPrompt: resume.systemPrompt } : {}),
      ...(typeof resume.temperature === "number"
        ? { temperature: resume.temperature }
        : {}),
      ...(resume.environmentId ? { environmentId: resume.environmentId } : {}),
      ...(resume.serverIds ? { serverIds: resume.serverIds } : {}),
    };
    // A session whose first turn named ONLY a host pinned no target of its
    // own, because `hostId` cannot be pinned: the ingest boundary's
    // `resumeConfig` projection is an allowlist and does not carry it (see the
    // schema's note). So a bare continuation of such a session knows neither
    // the server set NOR — the part that matters — the ENGINE.
    //
    // Refused, not resolved. "No host pointer, therefore emulated" is exactly
    // the silent emulation this whole path exists to remove, and it would be
    // worse on a continuation than on a first turn: the session's earlier
    // turns may have run a real harness, so the transcript would splice two
    // engines together with nothing in it saying where the seam is. The
    // caller re-sends the `hostId` the first turn's response reported, and the
    // host's CURRENT selection is re-resolved from it.
    //
    // SCOPE, and why it is complete rather than partial: this cannot recognise
    // a host-established session that ALSO pinned `serverIds`, because such a
    // continuation is byte-identical to an ordinary `serverIds` one and nothing
    // durable distinguishes them. Refusing every bare `serverIds` continuation
    // to cover it would break the pre-existing shape of this endpoint for
    // callers who never touched a host. So that combination is refused where it
    // is CREATED instead — `resolveChatSessionEngine`'s `surface-unpinnable-host`
    // rule — and a session that reaches this guard therefore either pins a
    // target the caller chose deliberately, or pins nothing and is refused here.
    if (!pins.environmentId && !pins.serverIds && !body.hostId) {
      markChatSendRejected(c, "host_target_required");
      return v1Error(
        c,
        "VALIDATION_ERROR",
        "This session pinned no target of its own — its first turn named a host, and hostId is per-turn rather than a resume pin. Re-send the same hostId (the first turn's response reported it) so this turn runs on the engine that host declares. The turn was refused rather than run on the emulated engine.",
        { reason: "HOST_TARGET_REQUIRED" },
      );
    }
    if (!configuring) {
      const session = existing;
      history = startEarly(
        async () => (await loadResumeHistory(session)) as ModelMessage[],
      );
    }
  } else {
    if (!body.projectId) {
      markChatSendRejected(c, "project_required");
      return v1Error(
        c,
        "VALIDATION_ERROR",
        "projectId is required to start a new session.",
      );
    }
    projectId = body.projectId;
    runtimeChatSessionId = randomUUID();
    pinnedReasoningEffort = body.reasoningEffort;
    pins = {
      modelId: body.modelId ?? "",
      toolMode: body.toolMode ?? "read_only",
      ...(body.systemPrompt ? { systemPrompt: body.systemPrompt } : {}),
      ...(body.temperature !== undefined
        ? { temperature: body.temperature }
        : {}),
      ...(body.environmentId ? { environmentId: body.environmentId } : {}),
      ...(body.serverIds ? { serverIds: body.serverIds } : {}),
    };
  }

  /**
   * The transcript is read while the turn goes on, and taken wherever the
   * serial read would already have failed the turn: a transcript that cannot
   * be read stays the error reported, before the brake and the lease.
   */
  const takeHistory = async () => {
    if (history) priorMessages = await takeEarly(history);
  };

  // --- Brake before spending ----------------------------------------------
  const orgKey =
    c.get("mcpjamOrganizationId") ??
    c.get("workosUserId") ??
    `project:${projectId}`;
  if (!acquireTurnSlot(orgKey)) {
    await takeHistory();
    return v1Error(
      c,
      "RATE_LIMITED",
      `Too many concurrent turns for this organization (max ${MAX_CONCURRENT_TURNS_PER_ORG}).`,
    );
  }

  const startedAt = Date.now();
  let manager: MCPClientManager | undefined;
  let leaseTurnId: string | undefined;
  let executionOwnerToken: string | undefined;
  let browser: ConversationBrowser | undefined;
  let browserAttached = false;
  let effectiveBrowserPolicy:
    ReturnType<typeof resolveTurnBrowserPolicy>["effectivePolicy"] | undefined;
  let wallClock: ReturnType<typeof setTimeout> | undefined;
  let browserOutbox: ReturnType<typeof createBrowserArtifactOutbox> | undefined;
  let browserReason: string | undefined;
  let browserSuppression: BrowserSuppressionCode | undefined;
  let browserRefusal: BrowserRefusalReason | undefined;
  const browserEvidence: BrowserScreenshotEvidence[] = [];
  const browserNotices: string[] = [];
  let builtInTools: ToolSet | undefined;
  let browserHandle: BuiltInToolContext["browserSessionHandle"];
  let handoffWaited = false;
  let handoffResumed = false;
  let leaseSettled = false;
  let turnSucceeded = false;
  // This route persists harness turns itself, so the engine's resume-state
  // commit rides the first write that lands and the lane advances with the
  // transcript. A commit with no proven first write is marked unknown in the
  // `finally`; a duplicate receipt does not prove the sidecar was applied.
  let unsettledHarnessCommit: HarnessSessionCommitPayload | undefined;
  let unsettledHarnessRequestId: string | undefined;
  const persistTurn = async (
    ...[options, c]: Parameters<typeof persistChatSessionToConvex>
  ) => {
    const outcome = await persistChatSessionToConvex(
      unsettledHarnessCommit
        ? { ...options, harnessSessionCommit: unsettledHarnessCommit }
        : options,
      c,
    );
    if (outcome.outcome === "saved") {
      unsettledHarnessCommit = undefined;
      unsettledHarnessRequestId = undefined;
    }
    return outcome;
  };
  /**
   * Set the instant before the engine is invoked, and never cleared.
   *
   * It gates the lease RELEASE in the `finally`, and the distinction it draws
   * is the whole idempotency guarantee. Releasing a lease frees its
   * idempotencyKey to claim a fresh one — which is exactly right for a turn
   * that died BEFORE any model call (bad target, dead server, unresolvable
   * model): the caller's retry should run, and holding the session locked for
   * the full TTL would be a self-inflicted outage on the failure path.
   *
   * It is exactly WRONG once the engine has been entered. A turn that timed
   * out or hit an engine error after tool calls already executed has spent
   * money and may have caused side effects on the caller's servers; releasing
   * there would let the required-and-stable idempotencyKey re-run all of it,
   * which is the precise scenario the lease exists to prevent. Those turns
   * keep the lease and let the TTL expire it.
   */
  let modelCallStarted = false;
  /**
   * The conversation's throwaway box, held for a harness turn. `resources`
   * owns its release, run in the `finally`, which leaves the box for the next
   * turn; a box still being booked then is released when it arrives.
   */
  let conversationBox: HarnessBox | undefined;
  const resources = new TurnResources((error) => {
    logger.warn("[v1/chat-sessions] conversation box release failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  });
  let toolListing: ReturnType<typeof shareToolListing> | undefined;
  const abortController = new AbortController();
  const requestSignal = c.req.raw.signal;
  const stop = new ChatTurnStop();
  const onRequestAbort = () => {
    stop.observe("request_aborted");
    abortController.abort();
  };
  if (requestSignal.aborted) onRequestAbort();
  else requestSignal.addEventListener("abort", onRequestAbort, { once: true });

  try {
    // Read beside the claim. The environment step takes it, so its refusal
    // still comes after anything the claim answers.
    const capabilities = startEarly(() => readChatCapabilities(client, projectId));
    // --- The lease. Before ANY model call. --------------------------------
    let lease: LeaseResult;
    try {
      lease = savedTurn ? { status: "claimed", turnId: savedTurn.turnId, leasedUntil: 0,
        sessionId: savedTurn.sessionId, executionOwnerToken: savedTurn.executionOwnerToken,
      } : await claimTurnLease(client, {
        idempotencyKey: body.idempotencyKey,
        ...(interactive ? {interactiveApproval: true} : {}),
        ...(interactive || body.browser || existing?.apiConfigState === "unconfigured"
          ? {
              requestFingerprint: createHash("sha256")
                .update(interactive ? canonicalJson(body) : JSON.stringify(body))
                .digest("hex"),
            }
          : {}),
        ...(body.sessionId ? { sessionId: body.sessionId } : { projectId }),
      });
    } catch (error) {
      await takeHistory();
      throw new WebRouteError(
        502,
        ErrorCode.SERVER_UNREACHABLE,
        `Could not claim a turn lease, so the turn was not started: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }

    if (lease.status !== "claimed") await takeHistory();
    if (lease.status === "paused") {
      const pause = await readApiTurnInput(c, lease.turnId);
      return v1Resource(c, pause ?? await readApiApproval(c, lease.turnId), 202);
    }
    if (lease.status === "in_progress") {
      return v1Error(
        c,
        "CONFLICT",
        "Another turn is already running on this session. Wait for it to finish, then retry.",
        {
          reason: "TURN_IN_PROGRESS",
          retryAfterMs: Math.min(lease.retryAfterMs, 2_000),
        },
      );
    }
    if (
      lease.status === "conflict" ||
      lease.status === "unknown" ||
      lease.status === "failed"
    ) {
      return v1Error(
        c,
        "CONFLICT",
        "This idempotency key cannot start another execution.",
        {
          reason:
            lease.status === "conflict" ? lease.reason : "TURN_OUTCOME_UNKNOWN",
        },
      );
    }
    if (lease.status === "completed") {
      // The same key already produced a turn. Report the identity of what was
      // recorded and spend nothing: the transcript and trace reads serve the
      // content, and re-running would bill a second time for an answer that
      // already exists.
      markChatSendCompleted(c, lease.sessionId ?? body.sessionId);
      return v1Resource(c, {
        sessionId: lease.sessionId ?? body.sessionId ?? null,
        turnId: lease.turnId,
        projectId,
        persisted: { outcome: "duplicate" as const },
        origin: "api" as const,
        replay: true as const,
        message:
          "A turn with this idempotencyKey already completed. Read it with GET /v1/chat-sessions/{sessionId}/trace.",
      });
    }

    if (lease.status !== "claimed") throw new Error("Unexpected lease state");
    leaseTurnId = lease.turnId;
    executionOwnerToken = lease.executionOwnerToken;
    // Taken once the lease is recorded, so the `finally` releases it when the
    // transcript cannot be read, as for any turn that stops before a model.
    await takeHistory();
    if (interactive && !savedTurn) {
      const unavailable = durableApprovalProxyError(c);
      if (unavailable) return unavailable;
    }
    if (body.browser || (interactive && !savedTurn)) {
      if (!executionOwnerToken)
        throw new SessionBrowserError(
          "BROWSER_NOT_AVAILABLE",
          422,
          "Deploy the session browser backend before enabling browser turns.",
        );
      const shell = await new BrowserSessionService().agentRequest<{
        sessionId: string;
        chatSessionId: string;
      }>("create_shell", {
        bearer: authHeader,
        projectId,
        signal: abortController.signal,
        body: { turnId: leaseTurnId, executionOwnerToken },
      });
      runtimeChatSessionId = shell.chatSessionId;
      existing = await resolveScopedSession(client, shell.sessionId, projectId);
      expectedVersion = existing.version;
    }

    // --- Target + model ---------------------------------------------------
    // Read once per turn, beside the target: the API keeps no session state
    // where the flag could be kept (HARN-266).
    const presenting = startEarly(() =>
      presentsClient("api", authHeader, {
        chatSessionId: runtimeChatSessionId,
        turnId: leaseTurnId,
      }),
    );
    const target = await resolveChatSessionEnvironment(
      client,
      projectId,
      {
        ...(pins.environmentId ? { environmentId: pins.environmentId } : {}),
        ...(pins.serverIds ? { serverIds: pins.serverIds } : {}),
        // Per-turn, off the BODY on every turn including continuations — it is
        // not a resume pin (see the schema's note on why it cannot be one).
        ...(body.hostId ? { hostId: body.hostId } : {}),
      },
      // The turn's own controller, so a host fetch stops with the turn rather
      // than running on to its own timeout after the caller has gone.
      { authHeader, signal: abortController.signal, capabilities },
    );
    // A bare server list carries no client, so it keeps the SDK's defaults.
    const presentation = (await takeEarly(presenting))
      ? noScreenPresentation("api", target.host?.runtimeConfig)
      : undefined;
    // A host-only turn deliberately pins NOTHING here. Pinning the resolved
    // server set would look like a convenience and behave like a trap twice
    // over: a bare continuation would then have a target, run the emulated
    // engine and answer 200 for a session established on a harness; and a
    // continuation that DID re-send `hostId` would connect the set the first
    // turn resolved rather than the one the host selects now, so a host edit
    // would be invisible to the session it was made for. The host is the
    // authority on both, and re-resolving it per turn is the only way to keep
    // it one. The continuation guard above is what makes the absence safe.
    // Narrowed as PAIRS. `createManualHostedConnection` pairs ids and names
    // POSITIONALLY (`buildServerNamesById`), so filtering the ids while
    // passing the target's original name array would relabel every server
    // after the first gap — selecting only the second server would give it the
    // first one's name, and an OAuth or connection failure would then name the
    // wrong server to the caller.
    //
    // An EMPTY `allowedServerIds` narrows to nothing rather than meaning
    // "omitted". Treating `[]` as "no filter" would have run the turn against
    // every server in the target — the opposite of what the field says, and
    // unsafe under `toolMode: "auto"`, where it would enable side effects on
    // servers the caller just tried to exclude. `allowedTools: []` already
    // means "none"; these two must not disagree about what an empty allowlist
    // is.
    const allowed = body.allowedServerIds;
    const { selected, names: selectedServerNames } = narrowTarget(
      target,
      allowed,
    );
    if (selected.length === 0 && pins.serverIds?.length !== 0) {
      markChatSendRejected(c, "no_servers_selected");
      throw new WebRouteError(
        400,
        ErrorCode.VALIDATION_ERROR,
        allowed?.length === 0
          ? "allowedServerIds is empty, so no server would be connected. Omit it to use the whole target."
          : "allowedServerIds excluded every server the target resolves to.",
      );
    }
    const selectedServerIds = selected.map((entry) => entry.id);
    // Built from the PAIRS, not from `selectedServerNames`: that array is
    // all-or-nothing on purpose, so one unnamed server would strip the labels
    // off every named one and send the whole turn back to raw ids.
    const serverLabels = serverLabelsFor(selected);

    if (!pins.modelId) {
      const fallback =
        target.resolvedEnvironment?.host.runtimeConfig.modelId ??
        target.host?.runtimeConfig.modelId;
      if (typeof fallback !== "string" || !fallback.trim()) {
        markChatSendRejected(c, "model_required");
        throw new WebRouteError(
          400,
          ErrorCode.VALIDATION_ERROR,
          "Choose a model for this session or configure one on its client.",
        );
      }
      assertUnambiguousModelId(fallback, hostChoosesModel(target.host));
      pins.modelId = fallback;
    }
    assertNativeDiscovery({ required: existing?.resumeConfig?.requireNativeToolDiscovery === true || target.resolvedEnvironment?.host.runtimeConfig.requireNativeToolDiscovery === true || target.host?.runtimeConfig.requireNativeToolDiscovery === true });
    const resolvedModelDefinition = await resolveHostModelDefinition({
      modelId: pins.modelId,
      projectId,
      auth: { authHeader },
    });

    // The host's saved selection, only for the model this turn runs: a saved
    // selection (and its effort) belongs to one model and must never be carried
    // onto a different one the body named. Read once so the prepare step, the
    // runtime resolution and the resume record cannot disagree about the effort.
    const hostSelection = hostSelectionForModel(
      target.host?.runtimeConfig,
      String(resolvedModelDefinition.id),
    );
    const routingSelection = hostRoutingSelectionForModel(
      target.host?.runtimeConfig,
      resolvedModelDefinition,
    );
    // Every check below (the harness gate, skill gating, dispatch) reads the
    // definition the rail agrees with: a non-hosted selection is `hosted:
    // false`, as on the web and MCP chat routes.
    const modelDefinition = withSelectionRouting(
      resolvedModelDefinition,
      routingSelection,
    );
    // The session's pinned effort (first turn's request, reloaded from
    // `resumeConfig` on a continuation) wins over the host's saved one, the
    // same order `/stream` applies a top-level effort over a selection. A
    // session keeps the effort it ran at: what the first turn recorded is what
    // continuations reload, including one that came from the host.
    const turnReasoningEffort =
      pinnedReasoningEffort ?? hostSelection?.settings?.reasoningEffort;
    // Compatibility origin cannot be stored on a session selection.
    const selectionOrigin = routingSelection ? readRuntimeModelChoice(target.host?.runtimeConfig).origin : undefined;
    const sessionModelSelection = selectionOrigin ? undefined : ranTurnSelection({
      selection: routingSelection,
      model: modelDefinition,
      reasoningEffort: turnReasoningEffort,
    });
    // An effort replaces the sampling temperature (`prepareChatV2` drops it).
    // One with a host-sourced effort must be dropped from what is recorded too,
    // or the resume config would claim a temperature the turn never ran at. An
    // effort sent in the body is already refused beside a temperature.
    const turnTemperature =
      turnReasoningEffort !== undefined ? undefined : pins.temperature;
    const { temperature: _unusedTemperature, ...pinsWithoutTemperature } = pins;
    // The effort the turn runs at is recorded with it (begin_model and failure
    // persistence included), so a failed turn still leaves its pin.
    const turnPins = {
      ...(turnTemperature === undefined ? pinsWithoutTemperature : pins),
      ...(turnReasoningEffort !== undefined
        ? { reasoningEffort: turnReasoningEffort }
        : {}),
    };

    // --- Engine pre-flight ------------------------------------------------
    //
    // BEFORE the connection and before any model call, so a harness host whose
    // runtime is unavailable costs nothing and gets ONE clear error naming the
    // missing piece. The alternative this replaces is the failure mode that
    // motivated the whole change: running the emulated engine and reporting a
    // 200, which is a wrong answer attributed to the wrong runtime.
    const engineDecision = resolveChatSessionEngine({
      ...(target.host ? { hostTarget: target.host } : {}),
      model: {
        id: String(modelDefinition.id),
        ...(modelDefinition.provider
          ? { provider: modelDefinition.provider }
          : {}),
        ...(modelDefinition.hosted === false ? { hosted: false } : {}),
        ...(modelDefinition.supportedReasoningEfforts
          ? {
              supportedReasoningEfforts:
                modelDefinition.supportedReasoningEfforts,
            }
          : {}),
      },
      hasSelectedMcpServers: selectedServerIds.length > 0,
      // What a LATER turn will be able to resolve on its own. A session that
      // pins `serverIds` can be continued with no pointer at all, so a host
      // reached by pointer cannot survive on it — see the unpinnable-host rule.
      sessionPinsOwnServerIds: pins.serverIds !== undefined,
      ...(turnReasoningEffort !== undefined
        ? { reasoningEffort: turnReasoningEffort }
        : {}),
      toolPolicy: {
        toolMode: pins.toolMode,
        ...(body.allowedTools ? { allowedTools: body.allowedTools } : {}),
        ...(body.maxToolCalls !== undefined
          ? { maxToolCalls: body.maxToolCalls }
          : {}),
      },
      ...(routingSelection ? { selection: routingSelection } : {}),
    });
    if (!engineDecision.ok) {
      return v1Error(
        c,
        "FEATURE_NOT_SUPPORTED",
        engineDecision.reason,
        {
          reason: "HARNESS_UNAVAILABLE",
          harness: engineDecision.harness,
          // Branch on the KIND, never on the wording — a copy edit to the
          // reason above must not change what a caller does about it.
          kind: engineDecision.kind,
          ...(target.host ? { hostId: target.host.hostId } : {}),
        },
      );
    }
    const engine: ChatSessionEngine = engineDecision.engine;
    const adapter = engine.kind === "harness" ? getHarnessAdapter(engine.harness) : undefined;
    // `toolMode`, not the host's switch, narrows what an API turn runs.
    const frozenHostConfigId = target.resolvedEnvironment?.host.hostConfigId;
    if (interactive && (!adapter || !supportsDurableApiApprovals(adapter) || !frozenHostConfigId ||
        (savedTurn && savedTurn.hostConfigId !== frozenHostConfigId)))
      return v1Error(c, "FEATURE_NOT_SUPPORTED", "This saved runtime or configuration cannot resume a durable approval.");
    const requireToolApproval = interactive || appliedToolApproval(
      "api",
      target.host?.runtimeConfig.requireToolApproval,
    );
    if (engineDecision.warning) {
      logger.warn("[v1 chat-session] harness model not verified", {
        harness: engine.kind === "harness" ? engine.harness : undefined,
        modelId: String(modelDefinition.id),
        reason: engineDecision.warning,
      });
    }
    // A runtime on the customer's own account (Cursor) takes its box for that
    // credential, checked here as the Playground does: a turn without a ready
    // key reserves nothing and connects nothing.
    const boxReason: PlaygroundBoxReason =
      engine.kind === "harness" && harnessUsesExternalAccount(engine.harness)
        ? "credential"
        : "conversation";
    if (engine.kind === "harness" && boxReason === "credential") {
      const credentialRefusal = await playgroundCredentialRefusal({
        harnessId: engine.harness,
        bearer: authHeader,
        projectId,
        modelId: pins.modelId,
        signal: abortController.signal,
      });
      if (credentialRefusal) {
        return v1Error(c, "CONFLICT", credentialRefusal, {
          reason: "EXTERNAL_ACCOUNT_CREDENTIAL_UNAVAILABLE",
        });
      }
    }

    if (body.browser) {
      const stored = await getConversationBrowser({
        bearer: authHeader,
        projectId,
        wireUuid: runtimeChatSessionId,
        signal: abortController.signal,
      });
      const resolved = resolveTurnBrowserPolicy({
        body: body.browser,
        stored,
        hostId: target.host?.hostId,
        hostRuntimeConfig: target.host?.runtimeConfig,
        toolMode: pins.toolMode,
      });
      effectiveBrowserPolicy = resolved.effectivePolicy;
      // Secrets the browser may type; they reach browser commands only, never
      // the box.
      const browserSecrets = await resolveBrowserSecrets({
        bearer: authHeader,
        projectId,
        ...(pins.environmentId ? { environmentId: pins.environmentId } : {}),
        chatSessionId: runtimeChatSessionId,
      });
      const context: BuiltInToolContext = {
        ...(webmcpPolicyFromMcpProfile(target.host?.runtimeConfig?.mcpProfile)
          ? {}
          : { browserWebmcp: false }),
        // The harness box is acquired after the browser attaches, so its apps
        // are resolved when the agent first opens a localhost page.
        ...(engine.kind === "harness"
          ? {
              browserPreviewWorkspace: () =>
                conversationBox
                  ? { sandboxId: conversationBox.binding.sandboxId }
                  : undefined,
            }
          : {}),
        authHeader,
        projectId,
        chatSessionId: runtimeChatSessionId,
        requireToolApproval,
        browserApprovalDelivery: {
          kind: "session-policy",
          policy: resolved.policy,
          effectivePolicy: resolved.effectivePolicy,
        },
        browserSessionScope: {
          kind: "conversation",
          sessionId: runtimeChatSessionId,
          ...(target.host ? { hostId: target.host.hostId } : {}),
        },
        browserProfileId: resolved.profileId,
        browserHandoffMaxWaitMs: 15_000,
        onBrowserHandoffWaiting: (state) => {
          if (state.waiting) handoffWaited = true;
          else if (state.resumed) handoffResumed = true;
        },
        onBrowserNotice: (notice) => browserNotices.push(notice),
        onToolSuppressed: (item) => {
          browserReason = item.reason;
          browserSuppression ??= item.code;
        },
        browserCorrelation: {
          chatSessionId: runtimeChatSessionId,
          turnId: leaseTurnId,
        },
        ...(browserSecrets.length > 0
          ? {
              browserSecrets,
              onBrowserSecretDelivered: () => {
                void markRuntimeSecretsDelivered(authHeader, {
                  projectId,
                  ...(pins.environmentId
                    ? { environmentId: pins.environmentId }
                    : {}),
                  secretCount: browserSecrets.length,
                });
              },
            }
          : {}),
      };
      const eligible = admitPresentedTools(
        presentation,
        resolveHostTools({ builtInToolIds: ["browser"] }, context),
      );
      if (eligible && Object.keys(eligible).length) {
        browser = await openConversationBrowser({
          bearer: authHeader,
          projectId,
          wireUuid: runtimeChatSessionId,
          policy: resolved.policy,
          profileId: resolved.profileId,
          hostId: target.host?.hostId,
          environmentId: pins.environmentId,
          signal: abortController.signal,
        });
        browserHandle = await provisionConversationBrowser({
          bearer: authHeader,
          projectId,
          wireUuid: runtimeChatSessionId,
          hostId: target.host?.hostId,
          profileId: resolved.profileId,
          signal: abortController.signal,
          onNotice: context.onBrowserNotice,
        });
        const outbox = (browserOutbox = createBrowserArtifactOutbox({
          chatSessionId: runtimeChatSessionId,
          convexAuthToken: authHeader.replace(/^Bearer /, ""),
          logScope: "v1-session-browser",
        }));
        const browserTools =
          admitPresentedTools(
            presentation,
            resolveHostTools(
              { builtInToolIds: ["browser"] },
              { ...context, browserSessionHandle: browserHandle },
            ),
          ) ?? {};
        builtInTools = wrapBrowserToolsForEvidence(browserTools, {
          turnId: leaseTurnId,
          promptIndex: priorMessages.filter(
            (message) => message.role === "user",
          ).length,
          evidence: browserEvidence,
          persist: async (step) => {
            outbox.enqueueSteps([step], step.promptIndex ?? 0);
            await flushBrowserEvidence(outbox);
            return undefined;
          },
        });
        browserAttached = Object.keys(builtInTools).length > 0;
      } else
        browserReason ??=
          "The browser capability is unavailable on this deployment.";
      // An explicit request that did not attach: tell the model why, so it
      // explains instead of reaching for a shell browser.
      browserRefusal = browserAttached
        ? undefined
        : classifyBrowserRefusal({
            configured: true,
            advertised: false,
            suppression: browserSuppression,
            hostedMode: HOSTED_MODE,
          });
    }

    const budget = body.browser ? 150_000 : TURN_WALL_CLOCK_MS;
    wallClock = setTimeout(() => {
      stop.observe("turn_deadline");
      abortController.abort();
    }, budget);
    stop.arm(budget);

    // A harness turn's box is booked now, while the turn connects, lists
    // tools and prepares; it is taken, and a refusal reported, where the turn
    // reaches the box below. Only a pinned environment is the box's grant,
    // never the trace composition.
    const boxArgs = {
      bearer: authHeader.replace(/^Bearer\s+/i, ""),
      projectId,
      chatSessionId: runtimeChatSessionId,
      ...(pins.environmentId ? { projectEnvironmentId: pins.environmentId } : {}),
      ...(engine.kind === "harness" ? { harness: engine.harness } : {}),
      signal: abortController.signal,
      // Creating or waking it counts toward the turn's box wake.
      timing,
    };
    const earlyBox =
      engine.kind === "harness"
        ? startPlaygroundBoxEarly(resources, boxReason, boxArgs, false)
        : undefined;

    // --- Connect ----------------------------------------------------------
    const connectableSelection = selected.filter(
      (entry) => !target.unavailableServerIds?.includes(entry.id),
    );
    const apiTurnMrtrEnabled = Boolean(
      interactive &&
      (!resumeInput || resumeInput.supportsSequentialForms) &&
      runtimeChatSessionId &&
      c.get("authMethod") === "workos_api_key" &&
      adapter &&
      supportsDurableManagedToolResults(
        adapter,
        configuredHarnessMcpDelivery({ mcpClient: adapter.mcpDelivery }),
      ),
    );
    const apiTurnMrtr = apiTurnMrtrEnabled
      ? createApiTurnMrtrRegistration({
          enabled: true,
          bearer: await getConvexBearerForRequest(c),
          projectId,
          chatSessionId: runtimeChatSessionId!,
          authPrincipal: resolveMrtrAuthPrincipal(c),
          manager: () => manager,
          serverName: (serverId) =>
            connectableSelection.find((entry) => entry.id === serverId)?.name,
        })
      : undefined;
    const connection = await createManualHostedConnection(
      c,
      {
        projectId,
        serverIds: connectableSelection.map((entry) => entry.id),
        ...(selectedServerNames
          ? {
              serverNames: connectableSelection.map((entry) => entry.name ?? entry.id),
            }
          : {}),
        clientCapabilities: presentation?.clientCapabilities,
      },
      connectionSchema,
      {
        timeoutMs: CONNECT_TIMEOUT_MS,
        tolerateServerRefusals: true,
        ...(apiTurnMrtr
          ? {
              mrtrInputCollectorForServer: apiTurnMrtr.mrtrInputCollectorForServer,
              mrtrInputOptionsForServer: apiTurnMrtr.mrtrInputOptionsForServer,
            }
          : {}),
        // This surface emulates no host persona — it is MCPJam's own agent —
        // and it ships the fulfiller, since `prepareChatV2` adds the
        // servers' skills to the turn's set, whose tools load only through the
        // verified read path in `server-skills.ts`. Without the declaration
        // the extension can never be active: the model is handed none of a
        // server's skills, so a server that serves skills is
        // indistinguishable from one that does not. A presented client's own
        // set replaces these defaults, as it does on every surface.
        advertiseSkillsExtension: true,
      },
    );
    manager = connection.manager;
    // Warm reuse on the web route's terms, with the organization the backend
    // returned for this project, never one the request named.
    if (harnessApiWarmEnabled())
      admitWarmChatManager(manager, target.organizationId, connectableSelection.length > 0);
    const unavailable: Record<string, unknown> = {
      ...Object.fromEntries(
        (target.unavailableServerIds ?? []).map((id) => [
          id,
          new WebRouteError(
            404,
            ErrorCode.NOT_FOUND,
            "Server is no longer available in this project",
          ),
        ]),
      ),
      ...connection.refusedServers,
    };

    // Two ways to say "no tools", answered identically. `allowedTools: []` is
    // an allowlist that admits nothing, which is the same request as
    // `maxToolCalls: 0`; letting them diverge would make one of them the
    // subtly broken one.
    const noTools = wantsNoTools(body);

    // The policy read below and `prepareChatV2` share one `tools/list` per
    // server, so the policy is decided on the tools the model is handed.
    stop.phase = "list_tools";
    toolListing = shareToolListing(manager);
    const { excluded, listed } = await computeExcludedToolNames(
      manager,
      selectedServerIds.filter((id) => !Object.hasOwn(unavailable, id)),
      {
        onUnavailable: (id, error) => { unavailable[id] = error; },
        toolMode: pins.toolMode,
        ...(body.allowedTools ? { allowedTools: body.allowedTools } : {}),
        // "No tools" is enforced by not ADVERTISING any, not by letting the
        // model call one and refusing at dispatch: an advertised tool has
        // already cost prompt tokens and shaped the model's plan, and a turn
        // that answers "I tried to call a tool and was blocked" is not the
        // turn the caller asked for.
        ...(noTools ? { excludeAll: true as const } : {}),
      },
    );

    stop.phase = "prepare";
    // One skill plan for this turn's engine, from the environment the turn
    // resolved. A client's turn (a host or a bare server list) carries its
    // client's selection, all visible by default, and its connected servers'
    // own skills join when the prompt is built. A named environment's turn
    // has exactly its own.
    const turnSkills = environmentTurnSkills({
      spec: target.resolvedEnvironment,
      attribution: target.attribution,
      ...(target.clientTurn ? { liveExtras: {} } : {}),
      runtime:
        engine.kind === "harness"
          ? { kind: "harness", harnessId: engine.harness }
          : { kind: "agent" },
      modelContextTokens: modelDefinition.contextLength,
    });

    const activeServerIds = selectedServerIds.filter((id) => !Object.hasOwn(unavailable, id));
    const prepared = await prepareChatV2({
      mcpClientManager: manager,
      // The engine, so the prompt holds only what that engine is handed: a
      // harness gets the servers' instructions from its own MCP client or,
      // on MCPJam's, from the harness turn.
      ...(engine.kind === "harness" ? { harness: engine.harness } : {}),
      requireToolApproval,
      ...(builtInTools ? { builtInTools } : {}),
      selectedServers: activeServerIds,
      isolatedServers: activeServerIds,
      // MCPJam's agent gets its skill tools from the plan. A harness gets its
      // skills on its box, so its prompt must not describe tools it lacks.
      ...(engine.kind === "harness" ? {} : { skills: turnSkills.skills }),
      // The turn's own controller, so a lazy body or file read stops with the
      // turn instead of running to its own fetch timeout.
      abortSignal: abortController.signal,
      // Without this every server-skill ref is namespaced by the raw server
      // id, in the skill list the model reads AND in the origin banner
      // prepended to loaded skill content.
      ...(serverLabels ? { serverLabels } : {}),
      modelDefinition,
      ...(pins.systemPrompt ? { systemPrompt: pins.systemPrompt } : {}),
      ...(turnTemperature !== undefined
        ? { temperature: turnTemperature }
        : {}),
      // Under an effort the resolved temperature is omitted (see prepareChatV2).
      ...(turnReasoningEffort !== undefined
        ? { reasoningEffort: turnReasoningEffort }
        : {}),
      ...(excluded.length > 0 ? { excludeMcpToolNames: excluded } : {}),
      // No progressive discovery: the caller chose this target deliberately
      // and wants to see what it advertises, not a search/load indirection.
      progressiveToolDiscovery: { enabled: false },
    }).catch((error: unknown) => {
      if (error instanceof HarnessToolNameCollisionError) return error;
      throw error;
    });
    // A harness would merge two of a server's tool names, so its calls could
    // not be attributed. Web chat refuses the same turn the same way.
    if (prepared instanceof HarnessToolNameCollisionError) {
      markChatSendRejected(c, "tool_name_collision");
      return v1Error(c, "VALIDATION_ERROR", prepared.message);
    }
    toolListing.end();

    // STEPS ARE NOT CALLS, which is why `maxToolCalls` is enforced here rather
    // than folded into the step budget. One step can emit several parallel
    // tool calls, so a step bound limits round trips and would let a caller
    // who asked for "at most 2 calls" get five.
    //
    // Computed BEFORE `resolveTurnRuntime`, which inspects the advertised set:
    // handing it the uncapped one would let it decide on a tool surface the
    // turn is not going to run with.
    //
    // The ZERO case clears the FINAL set rather than trusting the name
    // exclusion above. `prepareChatV2` applies `excludeMcpToolNames` and THEN
    // merges skill/meta tools, so a server advertising the skills extension
    // would still hand the model an executable `loadSkill` and its file
    // tools on a turn that asked for no tools at all. Excluding
    // names bounds what is LOADED; clearing the set is what makes "zero" true.
    const tools = noTools
      ? ({} as ToolSet)
      : body.maxToolCalls !== undefined && body.maxToolCalls > 0
      ? capToolCalls(prepared.allTools, body.maxToolCalls)
      : prepared.allTools;

    const runtime = await resolveTurnRuntime({
      modelDefinition,
      messages: [...priorMessages, { role: "user", content: body.message }],
      projectId,
      authHeader,
      sourceType: "direct",
      chatSessionId: runtimeChatSessionId,
      serverIds: selectedServerIds,
      tools,
      // The host's saved selection DECIDES THE RAIL (hosted / org / own key;
      // a stored legacy one never reaches MCPJam credits), and its effort is
      // applied on that rail (provider options on the direct engine, the
      // forwarded selection / top-level field on the hosted rails) or refused,
      // instead of dropped. Only a backend-resolvable selection is sent
      // (never `local` or legacy). An unlabelled host takes today's path.
      ...(routingSelection ? { modelSelection: routingSelection, modelSelectionOrigin: selectionOrigin } : {}),
      ...(turnReasoningEffort !== undefined
        ? { settings: { reasoningEffort: turnReasoningEffort } }
        : {}),
      // The harness selector rides the RUNTIME, which is where
      // `runUnifiedAssistantTurn` reads it from. Absent ⇒ the emulated engine,
      // byte-identical to every turn this surface ran before host targeting.
      ...(engine.kind === "harness" ? { harness: engine.harness } : {}),
    });
    for (const [id, error] of prepared.unavailableServers ?? []) unavailable[id] = error;
    const skippedServers = skippedServerDetails(
      unavailable,
      selectedServerIds,
      selectedServerNames ??
        selectedServerIds.map((id) => connection.serverNamesById?.[id] ?? id),
    );
    emitPluginServersUnavailable(null, runtimeChatSessionId, { serverIds: selectedServerIds, refused: unavailable });

    // Never emulate a harness. `runAssistantTurn` would log-and-degrade, and a
    // local-BYOK resolution drops `harness` entirely — both would answer 200
    // for a runtime that never ran.
    assertHarnessDispatchable({ engine, runtimeKind: runtime.runtime.kind });

    const maxSteps = Math.max(
      1,
      Math.min(body.maxSteps ?? DEFAULT_MAX_STEPS, MAX_STEPS_CEILING),
    );

    const setupAtTurn = await buildSetupManifest({
      environment: target.resolvedEnvironment,
      capabilities: turnSkills.skills.set,
      model: {
        id: String(modelDefinition.id),
        provider: modelDefinition.provider,
      },
      routingRef: routingSelection
        ? JSON.stringify(routingSelection)
        : runtime.modelSource === "mcpjam"
          ? "mcpjam-hosted"
          : undefined,
      engine: engine.kind === "harness" ? engine.harness : "emulated",
      venue: "hosted",
      systemPrompt: prepared.enhancedSystemPrompt,
      temperature: prepared.resolvedTemperature,
      reasoningEffort: turnReasoningEffort,
      requireToolApproval,
      serverIds: selectedServerIds.filter((id) => !unavailable[id]),
      tools,
      builtInIds: Object.keys(builtInTools ?? {}),
      connectionIds: prepared.connectionsAtTurn?.map((c) => c.connectionId),
      maxSteps,
      maxToolCalls: body.maxToolCalls,
      toolMode: pins.toolMode,
      allowedServerIds: body.allowedServerIds,
      allowedTools: body.allowedTools,
      policy: { progressiveToolDiscovery: prepared.progressivePlan?.enabled },
      executionPolicy: effectiveBrowserPolicy
        ? { browser: effectiveBrowserPolicy }
        : {},
      incomplete: prepared.liveServerSkills
        ? ["skill_provenance_unavailable"]
        : [],
    });

    const userMessage: ModelMessage = { role: "user", content: body.message };
    const inputMessages = [...priorMessages, userMessage, ...(resumeApproval ? approvalMessages(resumeApproval) : [])];

    let lastEngineError:
      | {
          message: string;
          code?: string;
          httpStatus?: number;
          isRetryable?: boolean;
          retryAfterMs?: number;
          refusal?: Record<string, unknown>;
          infra?: InfraFailureEvidence;
        }
      | undefined;

    // A cloud harness turn runs on this conversation's THROWAWAY box, the same
    // box the Playground gives it (keyed by the runtime chat session id), and
    // never on a persistent computer: no `resolveHarnessSandbox`, no
    // `projectComputers` row. Acquired before the model call so a refused box
    // spends nothing.
    if (engine.kind === "harness") {
      const unavailable = playgroundHarnessBoxUnavailableReason(
        engine.harness,
        boxReason,
      );
      if (unavailable) {
        return v1Error(c, "FEATURE_NOT_SUPPORTED", unavailable, {
          reason: "NOT_A_DATA_PLANE",
        });
      }
      const acquired = earlyBox
        ? await takeEarly(earlyBox)
        : await acquireOwnedPlaygroundHarnessBox(resources, boxArgs);
      if (!acquired.ok) {
        const trialRefusal = nativeHarnessRefusalDetails(
          acquired.refusal.code,
          c.get("mcpjamOrganizationId"),
        );
        if (trialRefusal) {
          return v1Error(c, "FORBIDDEN", acquired.refusal.error, trialRefusal);
        }
        const described = describePlaygroundBoxRefusal(
          engine.harness,
          boxReason,
          acquired.refusal,
        );
        const rateLimited =
          described.status === 429 || described.status === 503;
        // The control plane's own wait, so a caller backs off for as long as
        // it asked instead of guessing.
        const retryAfterMs = rateLimited
          ? acquired.refusal.retryAfterMs
          : undefined;
        return v1Error(
          c,
          rateLimited
            ? "RATE_LIMITED"
            : described.status === 403
              ? "FORBIDDEN"
              : described.status === 409
                ? "CONFLICT"
                : "INTERNAL_ERROR",
          described.message,
          {
            reason: "PLAYGROUND_SANDBOX_PROVISION_FAILED",
            ...(described.code ? { code: described.code } : {}),
          },
          retryAfterMs !== undefined
            ? {
                "Retry-After": String(
                  Math.max(1, Math.ceil(retryAfterMs / 1000)),
                ),
              }
            : undefined,
        );
      }
      conversationBox = acquired.box;
    }

    // Past this line the turn may have spent. See `modelCallStarted`.
    if (executionOwnerToken && !savedTurn)
      await new BrowserSessionService().agentRequest("begin_model", {
        bearer: authHeader,
        projectId,
        signal: abortController.signal,
        body: { turnId: leaseTurnId, executionOwnerToken, resumeConfig: turnPins },
      });
    modelCallStarted = true;
    // MCPJam's agent holds its skill tools, the connected servers' own among
    // them, and its engine starts next. A harness turn reports from its box
    // writer (`onBoxSkillsWritten` below).
    if (engine.kind !== "harness" && prepared.effectiveSkills) {
      reportSkillsDelivered("api", prepared.effectiveSkills);
    }
    stop.phase = "engine";
    const result = await runUnifiedAssistantTurn({
      runtime: runtime.runtime as never,
      streamSink: "none",
      persistMode: "caller",
      approvalMode: interactive ? "prompt" : engineApprovalMode("api"),
      ...(interactive && executionOwnerToken && frozenHostConfigId ? {harnessApiApproval: {
        turnId: leaseTurnId, executionOwnerToken, hostConfigId: frozenHostConfigId,
        resumeRequestJson: JSON.stringify(body), resuming: Boolean(resumeApproval),
      }} : {}),
      ...apiTurnFormOptions(apiTurnMrtr && executionOwnerToken && body.hostId && frozenHostConfigId ? {
        turnId: leaseTurnId, executionOwnerToken, hostId: body.hostId,
        hostConfigId: frozenHostConfigId, resumeRequestJson: JSON.stringify(body),
        capture: apiTurnMrtr.capture,
      } : undefined, resumeInput),
      turnTiming: timing,
      messages: inputMessages,
      modelDefinition,
      systemPrompt: appendBrowserRefusalContext(
        prepared.enhancedSystemPrompt,
        browserRefusal,
      ),
      serverInstructions: prepared.serverInstructions,
      tools,
      ...(builtInTools ? { builtInTools } : {}),
      mcpClientManager: manager,
      selectedServerIds,
      unavailableServerIds: Object.keys(unavailable),
      isGuest: Boolean(c.get("guestId")),
      hostedMode: true,
      authContext: { kind: "user_bearer", token: authHeader },
      sourceType: "direct",
      origin: "api",
      maxSteps,
      projectId,
      chatSessionId: runtimeChatSessionId,
      // How the harness's cloud sandbox reaches THIS inspector's MCP servers.
      // `runHarnessTurn` THROWS without it whenever servers are selected, and
      // this surface always has at least one — so a harness turn without it
      // could never have run. Same WEB-AUTHORIZED plane the eval runner and
      // the hosted chat routes resolve: this route builds an ephemeral
      // authorized manager exactly as they do, and deriving a different
      // strategy is how a sandbox ends up pointed at the wrong manager.
      ...(engine.kind === "harness"
        ? {
            harnessMcpProxy: resolveWebAuthorizedHarnessStrategy(),
            // The switch as this surface applies it, so the harness reads the
            // same policy the emulated engine's tools were built with.
            requireToolApproval,
            // The tools `read_only` kept from the emulated engine, refused
            // where the harness's own calls run.
            ...(pins.toolMode === "read_only"
              ? { harnessToolPolicy: toolModeHarnessPolicy(selectedServerIds, listed, excluded) }
              : {}),
          }
        : {}),
      ...(engine.kind === "harness" && conversationBox
        ? { harnessSandboxBinding: conversationBox.binding }
        : {}),
      // The turn's skill plan, which the harness carries out in its sandbox,
      // with the capability set that carries its plugins' versions. Harness-only:
      // the emulated arm ignores these fields, so gating on the engine keeps
      // every emulated turn byte-identical.
      ...(engine.kind === "harness"
        ? {
            skillPlan: turnSkills.skills,
            ...(turnSkills.capabilities
              ? { effectiveCapabilities: turnSkills.capabilities }
              : {}),
            onBoxSkillsWritten: (written: BoxSkillsResult) =>
              reportBoxSkillsDelivered("api", turnSkills.skills, written),
          }
        : {}),
      abortSignal: abortController.signal,
      ...(prepared.progressivePlan
        ? { progressivePlan: prepared.progressivePlan }
        : {}),
      ...(prepared.discoveryState
        ? { discoveryState: prepared.discoveryState }
        : {}),
      onEngineError: (event: {
        message: string;
        code?: string;
        httpStatus?: number;
        isRetryable?: boolean;
        retryAfterMs?: number;
        refusal?: Record<string, unknown>;
        infra?: InfraFailureEvidence;
      }) => {
        lastEngineError = event;
      },
    } as never);
    stop.phase = "finalize";
    unsettledHarnessCommit = assertChatHarnessSessionCommit(
      result.harnessSessionCommit,
    );
    unsettledHarnessRequestId = result.harnessRequestId;

    await runtime.finalizeUsage(result);
    const capturedForms = apiTurnMrtr?.capture() ?? [];
    if (capturedForms.length > 0) {
      const unconfirmed = lastEngineError?.code === ApiFormCommitUnconfirmedError.code
        ? lastEngineError
        : undefined;
      const pause = await readApiTurnInput(c, leaseTurnId).catch((error) => {
        if (!unconfirmed) throw error;
        reportRouteFailure("Could not verify the form checkpoint", error, {
          hop: "mcpjam_internal",
          source: "v1/chat-sessions/messages",
        });
        return null;
      });
      if (
        pause?.status === "pending" &&
        (!resumeInput ||
          capturedForms.some(({ continuationId }) => continuationId === pause.continuationId))
      ) {
        leaseSettled = true;
        return v1Resource(c, pause, 202);
      }
      if (unconfirmed) {
        captureTurnEvent(c, {
          startedAt,
          outcome: "failed",
          toolCallCount: result.toolCalls.length,
          engine: engineLabel(engine),
        });
        return v1Error(
          c,
          "CONFLICT",
          unconfirmed.message,
          { reason: ApiFormCommitUnconfirmedError.code, turnId: leaseTurnId },
        );
      }
    }
    if (resumeApproval) {
      const unknown = await verifyResumedCalls(c, resumeApproval, result.turnTrace?.spans ?? []);
      if (unknown) { leaseSettled = true; return unknown; }
    }
    if (interactive) {
      const pause = await readApiApproval(c, leaseTurnId);
      if (pause?.status === "paused") {
        leaseSettled = true;
        return v1Resource(c, pause, 202);
      }
    }
    // The record of what the turn ran with is written from its plan, so it
    // names exactly the skills the engine was handed.
    if (result.turnTrace)
      result.turnTrace = {
        ...result.turnTrace,
        ...(turnSkills.turnProvenance ?? {}),
        setupAtTurn,
      };

    // The wall clock fired, and the turn still DELIVERED: a Claude Code turn
    // waiting on background agents ends that wait at the deadline and keeps
    // the answer it already has (`claude-code-background-drain.ts`). Only the
    // harness's own report counts; a trace alone also exists for a turn that
    // paused for approval or a scope step-up.
    const timedOut =
      abortController.signal.aborted &&
      !(
        engine.kind === "harness" &&
        result.backgroundDrainEnded &&
        !lastEngineError
      );
    if (browserAttached) {
      result.messages = redactBrowserEvidenceTree(
        result.messages,
        browserEvidence,
      ) as typeof result.messages;
      result.toolResults = redactBrowserEvidenceTree(
        result.toolResults,
        browserEvidence,
      ) as typeof result.toolResults;
      if (result.turnTrace)
        result.turnTrace = redactBrowserEvidenceTree(
          result.turnTrace,
          browserEvidence,
        ) as typeof result.turnTrace;
    }

    if (
      browserAttached &&
      (timedOut || !result.turnTrace || lastEngineError)
    ) {
      // The shell and incrementally uploaded screenshots survive failure; retain
      // the partial transcript/trace as well so retries can inspect what ran.
      const failed = await persistTurn(
        {
          chatSessionId: runtimeChatSessionId,
          modelId: String(modelDefinition.id),
          modelSelection: sessionModelSelection,
          modelSource: runtime.modelSource,
          authHeader,
          projectId,
          sourceType: "direct",
          origin: "api",
          sessionMessages: result.messages,
          startedAt: existing?.startedAt ?? startedAt,
          lastActivityAt: Date.now(),
          resumeConfig: turnPins,
          turnLeaseOwnerToken: executionOwnerToken,
          turnTrace: {
            ...(result.turnTrace ?? {
              startedAt,
              endedAt: Date.now(),
              spans: [],
              promptIndex: priorMessages.filter(
                (message) => message.role === "user",
              ).length,
              modelId: String(modelDefinition.id),
            }),
            turnId: leaseTurnId,
            finishReason: timedOut ? "timeout" : "error",
            ...(browser
              ? {
                  browserAtTurn: {
                    browserSessionId: browser.browserSessionId,
                    bootId: browserHandle?.bootId,
                  },
                }
              : {}),
          },
          ...(expectedVersion !== undefined ? { expectedVersion } : {}),
        },
        c,
      );
      leaseSettled =
        failed.outcome === "saved" || failed.outcome === "duplicate";
    }

    if (timedOut) {
      stop.recordTimeout(c);
      captureTurnEvent(c, {
        startedAt,
        outcome: "timeout",
        toolCallCount: result.toolCalls.length,
        engine: engineLabel(engine),
      });
      return v1Error(
        c,
        "TIMEOUT",
        `The turn exceeded the ${body.browser ? 150 : TURN_WALL_CLOCK_MS / 1000}s limit.`,
        { reason: "TURN_TIMEOUT" },
      );
    }

    // Hosted-engine failure contract, copied from the agent route because the
    // trap is the same: a spend-precheck denial returns 200 with a JSON body,
    // so `onEngineError` fires while `turnTrace` is still populated. Checking
    // only for a missing trace would answer a silent empty-reply 200.
    const rateLimitCodes = new Set([
      "user_rate_limit",
      "org_rate_limit",
      "mcpjam_rate_limit",
      "spending_reservation_busy",
      "spend_budget_reached",
      "wallet_locked",
      "auto_topup_declined",
      "platform_free_budget_exhausted",
    ]);
    if (!result.turnTrace || lastEngineError) {
      const message =
        lastEngineError?.message ??
        "The turn failed: the engine returned no trace.";
      const effectiveCode =
        lastEngineError?.code ?? lastEngineError?.infra?.code;
      const infraIsNonRetryableSetup =
        lastEngineError?.infra?.source === "platform_setup" &&
        lastEngineError.infra.code !== "harness_broker_unavailable" &&
        (lastEngineError.infra.code === undefined ||
          !rateLimitCodes.has(lastEngineError.infra.code));
      const effectiveStatus =
        lastEngineError?.httpStatus ??
        (infraIsNonRetryableSetup
          ? undefined
          : lastEngineError?.infra?.httpStatus);
      const isGatewayCapacity =
        (effectiveStatus === 502 || effectiveStatus === 504) &&
        (lastEngineError?.refusal?.category === "platform_capacity" ||
          (effectiveCode === "provider_error" &&
            (lastEngineError?.isRetryable === true ||
              (typeof lastEngineError?.retryAfterMs === "number" &&
                lastEngineError.retryAfterMs > 0))));
      const rateLimited =
        effectiveStatus === 429 ||
        effectiveStatus === 503 ||
        isGatewayCapacity ||
        (effectiveCode !== undefined && rateLimitCodes.has(effectiveCode)) ||
        runtime.classifyFailure(message) === "rate_limited";
      captureTurnEvent(c, {
        startedAt,
        outcome: rateLimited ? "rate_limited" : "failed",
        toolCallCount: result.toolCalls.length,
        engine: engineLabel(engine),
      });
      // A native harness the organization's trial no longer covers. Refused
      // before the turn started, so nothing ran and nothing was charged.
      const trialRefusal = nativeHarnessRefusalDetails(
        lastEngineError?.infra?.code,
        c.get("mcpjamOrganizationId"),
      );
      if (trialRefusal) return v1Error(c, "FORBIDDEN", message, trialRefusal);
      // A later model step can also be refused after earlier tools ran.
      // Preserve the turn lease when surfacing the stream's refusal.
      if (
        lastEngineError?.infra?.source === "backend_model" &&
        lastEngineError.httpStatus === 400 &&
        lastEngineError.code === "capability_missing"
      ) {
        throw aiRefusalRouteError(lastEngineError.code, message);
      }
      const refusal = asHarnessAiRefusalRouteError(
        message,
        lastEngineError?.infra,
      );
      if (refusal) {
        // The broker refused before generation. Protected turns have already
        // crossed the backend's begin_model boundary and cannot be released here.
        if (!executionOwnerToken) modelCallStarted = false;
        throw refusal;
      }
      const retryAfterHeaders =
        typeof lastEngineError?.retryAfterMs === "number" &&
        lastEngineError.retryAfterMs > 0
          ? {
              "Retry-After": String(
                Math.max(1, Math.ceil(lastEngineError.retryAfterMs / 1000)),
              ),
            }
          : undefined;
      return v1Error(
        c,
        rateLimited ? "RATE_LIMITED" : "INTERNAL_ERROR",
        message,
        {
          reason: rateLimited
            ? (effectiveCode ?? "ORG_RATE_LIMIT")
            : "TURN_FAILED",
          ...(lastEngineError?.refusal
            ? { refusal: lastEngineError.refusal }
            : {}),
          ...(typeof lastEngineError?.retryAfterMs === "number" &&
          lastEngineError.retryAfterMs > 0
            ? { retryAfterMs: lastEngineError.retryAfterMs }
            : {}),
        },
        retryAfterHeaders,
      );
    }

    // --- Persist ----------------------------------------------------------
    const resumeConfig: ResumeConfig = {
      ...(pins.systemPrompt ? { systemPrompt: pins.systemPrompt } : {}),
      ...(turnTemperature !== undefined
        ? { temperature: turnTemperature }
        : {}),
      // What the conversation ran at (from the host's saved selection), so a
      // reopened chat shows it. Absent when the turn had none.
      ...(turnReasoningEffort !== undefined
        ? { reasoningEffort: turnReasoningEffort }
        : {}),
      selectedServers: selectedServerIds,
      // The four agent pins. First-write-wins is enforced at the ingest
      // boundary, so resending them on a continuation is harmless — and
      // sending them keeps a session created before a pin existed from
      // staying unpinned forever.
      modelId: pins.modelId,
      toolMode: pins.toolMode,
      ...(pins.environmentId ? { environmentId: pins.environmentId } : {}),
      ...(pins.serverIds ? { serverIds: pins.serverIds } : {}),
    };

    const persisted = await persistTurn(
      {
        chatSessionId: runtimeChatSessionId,
        modelId: String(modelDefinition.id),
        modelSelection: sessionModelSelection,
        modelSource: runtime.modelSource,
        authHeader,
        projectId,
        sourceType: "direct",
        origin: "api",
        sessionMessages: result.messages,
        startedAt: existing?.startedAt ?? startedAt,
        lastActivityAt: Date.now(),
        resumeConfig,
        // The lease minted this id and the ingest dedupes on it. They MUST be
        // the same value: a fresh uuid here would leave the lease naming a
        // turn the transcript never records, and the replay branch above would
        // hand callers an id no read can resolve.
        ...(executionOwnerToken
          ? { turnLeaseOwnerToken: executionOwnerToken }
          : {}),
        turnTrace: {
          ...result.turnTrace,
          turnId: leaseTurnId,
          ...(browser
            ? {
                browserAtTurn: {
                  browserSessionId: browser.browserSessionId,
                  ...(browserHandle?.bootId
                    ? { bootId: browserHandle.bootId }
                    : {}),
                  ...(browser.box ? { box: browser.box } : {}),
                },
              }
            : {}),
        },
        ...(expectedVersion !== undefined ? { expectedVersion } : {}),
      },
      c,
    );

    if (persisted.outcome === "conflict") {
      return v1Error(
        c,
        "CONFLICT",
        "The session changed while this turn was running, so the transcript was not written. Re-read the session and retry.",
        {
          reason: "SESSION_VERSION_CONFLICT",
          ...(persisted.currentVersion !== undefined
            ? { currentVersion: persisted.currentVersion }
            : {}),
        },
      );
    }
    if (browserOutbox) {
      await flushBrowserEvidence(browserOutbox);
      try {
        const artifacts = (await client.query(
          "chatSessions:getBrowserArtifacts" as never,
          { sessionId: existing!._id } as never,
        )) as {
          browserInteractionSteps?: Array<{
            turnId?: string;
            toolCallId: string;
            stepIndex: number;
            screenshotUrl?: string;
          }>;
        };
        for (const item of browserEvidence) {
          const step = artifacts.browserInteractionSteps?.find(
            (step) =>
              step.turnId === item.turnId &&
              step.toolCallId === item.toolCallId &&
              step.stepIndex === item.stepIndex,
          );
          // Screenshot links only as signed `/web/artifact` links (MJ-005).
          const url = publicArtifactLink(step?.screenshotUrl);
          if (url) {
            item.url = url;
            item.status = "ready";
          }
        }
      } catch {
        /* Evidence is explicitly unavailable when the read fails. */
      }
    }
    // The ingest either applied the turn or recognized it as already applied;
    // either way the lease's completion rides inside that mutation, so the
    // `finally` below must not release it.
    leaseSettled =
      persisted.outcome === "saved" || persisted.outcome === "duplicate";

    if (
      persisted.outcome === "failed" ||
      persisted.outcome === "not-attempted" ||
      persisted.outcome === "skipped"
    ) {
      // The turn RAN and SPENT. Reporting a 500 would tell the caller nothing
      // happened, and their retry would spend again — so this is a 200 whose
      // `persisted` block says plainly that the transcript did not land.
      logger.warn("[v1/chat-sessions] turn ran but was not persisted", {
        outcome: persisted.outcome,
        chatSessionId: runtimeChatSessionId,
      });
    }

    const sessionDocId =
      ("sessionDocId" in persisted ? persisted.sessionDocId : undefined) ??
      existing?._id ??
      lease.sessionId;

    captureTurnEvent(c, {
      startedAt,
      outcome: "ok",
      toolCallCount: result.toolCalls.length,
      engine: engineLabel(engine),
    });

    // No materialized project secret can be in this turn's payloads: this route
    // runs MCP SERVER TOOLS ONLY — there is no sandbox and no bash — so nothing
    // was ever delivered into a box for a tool to echo back. The parameter is
    // threaded rather than dropped so that the day this route gains a sandbox,
    // the scrub is already in the path instead of a thing to remember; wiring
    // it then is one assignment here.
    const secretScrubber = undefined;

    turnSucceeded =
      persisted.outcome === "saved" || persisted.outcome === "duplicate";
    if (turnSucceeded) markChatSendCompleted(c, sessionDocId);
    return v1Resource(c, {
      // May be null ONLY when the persist did not land — the caller then knows
      // from `persisted.outcome` that there is nothing to read back yet, which
      // is better than an id that resolves to nothing.
      sessionId: sessionDocId ?? null,
      chatSessionId: runtimeChatSessionId,
      ...(body.browser
        ? {
            browser: {
              attached: browserAttached,
              ...(browser
                ? {
                    browserSessionId: browser.browserSessionId,
                    state: browser.state,
                    policy: browser.policy,
                    effectivePolicy: effectiveBrowserPolicy,
                    profileId: browser.profileId,
                    bootId: browserHandle?.bootId,
                  }
                : {}),
              ...(!browserAttached
                ? {
                    reason:
                      browserReason ??
                      "Browser was not requested for this turn.",
                    ...(browserRefusal ? { refusal: browserRefusal } : {}),
                  }
                : {}),
              handoff: { waited: handoffWaited, resumed: handoffResumed },
              notices: browserNotices,
              screenshots: browserEvidence,
            },
          }
        : {}),
      turnId: leaseTurnId,
      // The project this turn ran in, which on a CONTINUATION the caller never
      // sent: it comes off the session row. Without it a caller holding only
      // this response cannot say where the session lives, and the session
      // permalink an agent is meant to hand back cannot be composed at all.
      projectId,
      reply: extractAssistantText(result),
      finishReason: result.finishReason ?? null,
      toolCalls: joinToolCalls(
        result.toolCalls,
        result.toolResults,
        secretScrubber,
      ),
      trace: {
        turnId: leaseTurnId,
        spanCount: result.turnTrace.spans?.length ?? 0,
        spans: result.turnTrace.spans ?? [],
      },
      usage: {
        inputTokens: result.usage?.inputTokens ?? 0,
        outputTokens: result.usage?.outputTokens ?? 0,
        totalTokens:
          (result.usage?.inputTokens ?? 0) + (result.usage?.outputTokens ?? 0),
      },
      model: {
        id: String(modelDefinition.id),
        provider: providerOf(pins.modelId),
      },
      toolMode: pins.toolMode,
      /**
       * WHICH ENGINE RAN — `"emulated"` or `"harness:<id>"`, on every turn.
       *
       * Not decoration. This surface used to answer 200 for a harness-declaring
       * target while running the emulated engine, and the response said nothing
       * either way, so nothing downstream could tell. It is also what a caller
       * reads back the host from: a continuation that means to stay on a
       * harness re-sends the `hostId` reported alongside it, and one that
       * forgets is refused rather than answered by the other engine.
       */
      engine: engineLabel(engine),
      // The host this turn executed as, when there was one. Server-resolved —
      // an environment's own host, or the pointer the caller sent.
      ...(target.host ? { hostId: target.host.hostId } : {}),
      skippedServers,
      advertisedToolCount: Object.keys(tools).length,
      excludedToolCount: excluded.length,
      // Present only when the client asked for something this surface does not
      // run, so a caller that never configures built-ins sees no new field.
      ...(target.unappliedCapabilities
        ? {
            unappliedCapabilities: target.unappliedCapabilities.filter(
              (id) => id !== "browser" || !browserAttached,
            ),
          }
        : {}),
      persisted: {
        outcome: persisted.outcome,
        ...("version" in persisted && persisted.version !== undefined
          ? { version: persisted.version }
          : {}),
      },
      origin: "api" as const,
    });
  } catch (error) {
    if (error instanceof SessionBrowserError)
      return c.json(
        {
          error: {
            code: error.code,
            message: error.message,
            ...(error.retryAfterMs ? { retryAfterMs: error.retryAfterMs } : {}),
            ...(error.limit !== undefined ? { limit: error.limit } : {}),
          },
        },
        error.status,
      );
    const unavailable = browserFeatureUnavailable(error);
    if (unavailable)
      return v1Error(c, "FORBIDDEN", unavailable.message, unavailable.details);
    throw asAiRefusalRouteError(error) ?? error;
  } finally {
    clearTimeout(wallClock);
    toolListing?.end();
    // Not awaited: the release stops the heartbeat at once, and its `ended`
    // touch (up to 10s) must not hold the response. Every exit path reaches
    // this line.
    void resources.dispose();
    if (browserOutbox)
      await flushBrowserEvidence(browserOutbox);

    requestSignal.removeEventListener("abort", onRequestAbort);
    // Awaited on every exit, so the caller's next turn cannot race it.
    if (unsettledHarnessCommit && unsettledHarnessRequestId) {
      await markUncommittedHarnessLaneUnknown({
        commit: unsettledHarnessCommit,
        requestId: unsettledHarnessRequestId,
        projectId,
        bearer: authHeader,
      });
    }
    // Release admission before attempting desktop cleanup.
    if (shouldReleaseLease({ leaseTurnId, leaseSettled, modelCallStarted })) {
      await releaseTurnLease(client, leaseTurnId!, executionOwnerToken);
    }
    if (!body.sessionId && browser && !turnSucceeded) {
      try {
        if (modelCallStarted && !leaseSettled && executionOwnerToken) {
          await client.mutation(
            "chatSessions:transitionTurnLease" as never,
            { turnId: leaseTurnId, executionOwnerToken, op: "fail" } as never,
          );
        }
        await new BrowserSessionService().agentRequest("close", {
          bearer: authHeader,
          projectId,
          body: {
            sessionId: browser.browserSessionId,
            expectedBootId: browserHandle?.bootId,
          },
          signal: AbortSignal.timeout(10_000),
        });
      } catch (error) {
        logger.warn("[v1/chat-sessions] Failed to release first-turn browser", {
          error: error instanceof Error ? error.message : String(error),
          sessionId: runtimeChatSessionId,
        });
      }
    }
    releaseTurnSlot(orgKey);
    try {
      void manager?.disconnectAllServers().catch((error) => {
        logger.warn("[v1/chat-sessions] MCP manager teardown failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    } catch (error) {
      logger.warn(
        "[v1/chat-sessions] MCP manager teardown threw synchronously",
        {
          error: error instanceof Error ? error.message : String(error),
        },
      );
    }
  }
}

/** Minimal body shape `createManualHostedConnection` authorizes against. */
const connectionSchema = z.object({
  projectId: z.string().min(1),
  serverIds: z.array(z.string().min(1)),
  serverNames: z.array(z.string()).optional(),
  clientCapabilities: z.record(z.string(), z.unknown()).optional(),
});

/** Flatten this turn's assistant output to text. */
function extractAssistantText(result: {
  assistantMessages: Array<{ content: unknown }>;
}): string {
  const parts: string[] = [];
  for (const message of result.assistantMessages) {
    if (typeof message.content === "string") {
      if (message.content) parts.push(message.content);
      continue;
    }
    if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (
          part &&
          typeof part === "object" &&
          (part as { type?: string }).type === "text" &&
          typeof (part as { text?: unknown }).text === "string"
        ) {
          parts.push((part as { text: string }).text);
        }
      }
    }
  }
  return parts.join("\n").trim();
}

/**
 * Server-authoritative telemetry. Names, outcomes, counts and durations ONLY —
 * the messages and tool payloads on this route are customer conversation
 * content and never leave in an analytics event.
 */
function captureTurnEvent(
  c: Parameters<typeof captureServerEvent>[0],
  data: {
    startedAt: number;
    outcome: "ok" | "failed" | "rate_limited" | "timeout";
    toolCallCount: number;
    /** `"emulated"` | `"harness:<id>"`. Server-derived, never body-supplied. */
    engine: string;
  },
): void {
  captureServerEvent(c, "api_chat_session_turn_completed", {
    surface: "api",
    outcome: data.outcome,
    duration_ms: Date.now() - data.startedAt,
    tool_call_count: data.toolCallCount,
    engine: data.engine,
  });
}

export const __testing = {
  assertUnambiguousModelId,
  capToolCalls,
  narrowTarget,
  serverLabelsFor,
  shouldReleaseLease,
  wantsNoTools,
  computeExcludedToolNames,
  unappliedBuiltInToolIds,
  CONFIG_FIELDS,
  turnSchema,
};

export type { TurnBody };

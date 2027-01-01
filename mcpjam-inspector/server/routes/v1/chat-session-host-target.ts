import { readRuntimeModelChoice } from "../../utils/runtime-model-choice.js";
/**
 * HOST TARGETING for the v1 agent-Playground turn — which ENGINE runs it.
 *
 * WHY THIS EXISTS. `POST /v1/chat-sessions/messages` had no host concept at
 * all: it took a model plus an `environmentId`/`serverIds` target, and the
 * environment was consulted only for its SERVER selection. So a turn aimed at
 * an environment whose host declares `harness: "cursor"` ran MCPJam's EMULATED
 * engine and reported back a plain `anthropic/…` model — the product claimed
 * to have driven Cursor CLI and drove something else. That is the same false
 * green `services/evals/harness-admission.ts` was written to stop, arriving on
 * a different surface.
 *
 * The rule this module encodes is the one the browser route
 * (`routes/web/chat-v2.ts`) already follows, restated for a synchronous JSON
 * surface:
 *
 *   1. A host is named by an OPAQUE POINTER. `harness` and `computer` are
 *      never read from the request body — the turn schema is a `strictObject`,
 *      so a body carrying either is a 400, and the only value this module will
 *      look at is the one the SERVER fetched for that pointer.
 *   2. TWO POINTERS THAT DISAGREE ARE A REFUSAL, not a precedence puzzle. An
 *      environment resolves its own host; a `hostId` naming a different one is
 *      rejected rather than shadowed, exactly as `shared/execution-target.ts`
 *      rejects `hostId` + `executionTarget`.
 *   3. A HARNESS TARGET NEVER DEGRADES TO EMULATED. Every refusal below is
 *      pre-stream and named. The one outcome that must not exist is a 200 that
 *      ran the emulated engine while the caller believes it observed the real
 *      runtime.
 *
 * WHAT IS DIFFERENT HERE: this surface's `toolMode` / `allowedTools` /
 * `maxToolCalls` policy is applied by NOT ADVERTISING tools to the emulated
 * engine. A harness rebuilds its own MCP tool set inside the sandbox — from
 * `.mcp.json` or from host-executed specs — so the exclusion list does not
 * reach it. `toolMode`'s exclusions are enforced where its calls run instead
 * ({@link toolModeHarnessPolicy}); `allowedTools` and `maxToolCalls` are
 * refused by name. See {@link resolveChatSessionEngine}. Approval is not
 * refused: an API turn follows `turnApprovalPolicy("api")`, which leaves the
 * host's switch off.
 */
import { isAppHarness, isHarness, type AppHarness, type Harness, type RunnableHarness } from "@mcpjam/sdk/host-config/internal";
import { HARNESS_DESCRIPTORS } from "@/shared/harness-descriptors";
import {
  readXaaEnterprisePolicy,
  type ModelReasoningEffort,
  type ModelSelection,
  type RequestedModelSelection,
} from "@mcpjam/sdk";
import { selectionIfMatches } from "@mcpjam/sdk/browser";
import {
  readStoredModelSelection,
} from "../../utils/model-resolution-local.js";
import { routingSelectionForModel } from "../../utils/selection-rail.js";
import { ErrorCode, WebRouteError } from "../web/errors.js";
import {
  checkHarnessRuntimeAvailable,
  selectionReasoningEffort,
  type HarnessUnavailableKind,
} from "../../utils/harness/harness-availability.js";
import {
  getHarnessAdapter,
  harnessUsesExternalAccount,
} from "../../utils/harness/registry.js";
import { appliedToolApproval } from "@/shared/tool-approval";
import { harnessToolPolicyLaunchRefusal } from "../../utils/harness/harness-proxy-policy-enforcement.js";
import {
  classifyToolSafety,
  type ToolPolicySnapshot,
} from "@mcpjam/sdk/contract";

/**
 * A host this turn resolved SERVER-SIDE, and where the pointer came from.
 *
 * `runtimeConfig` is the authoritative payload — `fetchHostRuntimeConfig`'s
 * result for an explicit pointer, or the backend's own
 * `spec.host.runtimeConfig` for an environment. Typed as an open record for
 * the same reason `ResolvedEnvironmentRuntime` types it that way: it already
 * has one mirror, and a second would drift.
 */
export interface ChatSessionHostTarget {
  hostId: string;
  runtimeConfig: Record<string, unknown>;
  /** `environment` ⇒ the host rode the environment; `host` ⇒ an explicit `hostId`. */
  source: "environment" | "host";
}

/** The engine a turn will actually run on. Closed on purpose. */
export type ChatSessionEngine =
  | { kind: "emulated" }
  | { kind: "harness"; harness: RunnableHarness; hostId: string };

/**
 * How the response NAMES the engine that ran.
 *
 * Every turn reports it, not just harness ones — the same discipline
 * `executionEngineLabel` applies to eval runs, and for the same reason. A turn
 * that says nothing about its engine is indistinguishable from one that ran
 * the harness, and that ambiguity is what let the silent emulation on this
 * surface go unnoticed in the first place.
 */
export function engineLabel(engine: ChatSessionEngine): string {
  return engine.kind === "harness" ? `harness:${engine.harness}` : "emulated";
}

/**
 * The host-level `harness` selector, or undefined for the emulated engine.
 *
 * Only a REGISTERED id counts, asked of the shared `isHarness` primitive
 * rather than re-listing ids here. A host whose `agentLoop` names the runtime
 * is refused before this is read; see {@link resolveChatSessionEngine}.
 */
export function harnessOfRuntimeConfig(
  runtimeConfig: Record<string, unknown> | null | undefined,
): Harness | undefined {
  if (!runtimeConfig) return undefined;
  return isHarness(runtimeConfig.harness) ? runtimeConfig.harness : undefined;
}

/**
 * The host's harness picks the model on the customer's own account (Cursor
 * CLI), so the host's own runtime-chosen model (`cursor/auto`) runs on it.
 */
export function hostChoosesModel(
  hostTarget: ChatSessionHostTarget | undefined,
): boolean {
  const harness = harnessOfRuntimeConfig(hostTarget?.runtimeConfig);
  return harness !== undefined && harnessUsesExternalAccount(harness);
}

/**
 * Refuse a body that names a host TWICE and disagrees with itself.
 *
 * An environment pins its own host server-side. A `hostId` alongside it is
 * either redundant (same host — accepted, and a useful assertion for a caller
 * that wants the environment's host pinned in its own request) or a
 * contradiction. Picking a winner is precisely the silent shadowing
 * `shared/execution-target.ts` exists to prevent, so the contradiction is a
 * 400 that names both ids.
 */
export function assertHostPointerAgreement(args: {
  /** The `hostId` the caller sent, if any. */
  requestedHostId?: string;
  /** The host the resolved environment actually pins. */
  environmentHostId: string;
  environmentId: string;
}): void {
  if (!args.requestedHostId) return;
  if (args.requestedHostId === args.environmentHostId) return;
  throw new WebRouteError(
    400,
    ErrorCode.VALIDATION_ERROR,
    `hostId "${args.requestedHostId}" contradicts environment "${args.environmentId}", which runs on host "${args.environmentHostId}". An environment pins its own host — send the environment alone, or name its host.`,
    {
      reason: "HOST_TARGET_CONFLICT",
      hostId: args.requestedHostId,
      environmentHostId: args.environmentHostId,
      environmentId: args.environmentId,
    },
  );
}

/** Why this surface refused to run a harness turn. */
export type ChatSessionEngineRefusal = {
  harness: Harness;
  /** `surface-*` kinds are this route's own; the rest come from the shared gate. */
  kind:
    | HarnessUnavailableKind
    | "surface-agent-loop"
    | "surface-tool-policy"
    | "surface-unpinnable-host";
  reason: string;
};

export type ChatSessionEngineResult =
  | {
      ok: true;
      engine: ChatSessionEngine;
      /** Set when the turn may run but the evidence table has not verified
       *  this harness × model pair ("not verified for <harness> <version>"). */
      warning?: string;
    }
  | ({ ok: false } & ChatSessionEngineRefusal);

/**
 * The host's saved model selection, only when it is for `modelId`.
 *
 * A saved selection (and the reasoning effort in its settings) belongs to one
 * model; a turn that names a different model must not inherit it. Read with the
 * SDK validator, so a malformed stored selection reads as none.
 */
export function hostSelectionForModel(
  runtimeConfig: Record<string, unknown> | undefined,
  modelId: string,
): ModelSelection | undefined {
  return selectionIfMatches(
    readStoredModelSelection(readRuntimeModelChoice(runtimeConfig).selection),
    modelId,
  );
}

/**
 * The selection that DECIDES THE RAIL for this turn's model: the host's saved
 * selection, or a STORED legacy one ("own key only"), only when it is for
 * `model`. `undefined` for an unlabelled host (today's hosted-list routing) or
 * a turn on a different model.
 */
export function hostRoutingSelectionForModel(
  runtimeConfig: Record<string, unknown> | undefined,
  model: { id: string | { toString(): string }; provider?: string },
): RequestedModelSelection | undefined {
  return routingSelectionForModel(
    readRuntimeModelChoice(runtimeConfig).selection,
    model,
  );
}

/**
 * Decide the engine, or refuse with a named reason. Never falls back.
 *
 * The harness half delegates to `checkHarnessRuntimeAvailable` — the SAME gate
 * chat, swarms and eval admission call — rather than restating a subset of it.
 * A rule added there (a new capability, a new credential path) must apply here
 * too, and calling the one function is the only way to guarantee that.
 *
 * THE ORDER OF THE REFUSALS IS PART OF THE CONTRACT, because only the first one
 * is ever seen. They run MOST-FUNDAMENTAL FIRST — measured by how much of the
 * request the caller must abandon to get past each — so a caller never spends a
 * round trip fixing something that was not going to be enough:
 *
 *   1. AVAILABILITY. This deployment, this host, this model. No shape of
 *      request gets past it, so nothing may precede it: telling a caller to
 *      restructure their target and letting them hit an unconfigured computers
 *      plane afterwards is the same wasted round trip in the other direction.
 *      A host running a vendor's agent loop is refused here too: this route
 *      cannot run one, whatever the request says.
 *   2. UNPINNABLE HOST. A property of the SESSION, fixable only by starting a
 *      different one. Nothing in the next request can change it.
 *   3. TOOL POLICY. Fixable in the very next request — `toolMode: "auto"` with
 *      no `allowedTools`/`maxToolCalls`. The cheapest to fix, so it is last.
 *
 * The two `surface-*` rules on top of it are properties of THIS route, not of
 * any harness, and each closes a hole the shared gate cannot see:
 *
 *   - TOOL POLICY. `allowedTools` and `maxToolCalls` are enforced by
 *     withholding tools from the engine this route builds. A harness builds its
 *     own set in the sandbox, so the narrowing would evaporate while the
 *     response still reported it. Refused, so the caller opts out deliberately
 *     and knows what it authorized. `toolMode` is refused only where its
 *     exclusions cannot be sealed into the proxy the harness's MCP client dials.
 *   - AN UNPINNABLE HOST ON A SESSION THAT PINS A TARGET. `hostId` is per-turn
 *     and the backend's resume allowlist cannot carry it, so the route's
 *     continuation guard leans on a session having pinned NO target of its own:
 *     that absence is what marks it host-established and makes a bare
 *     continuation refusable. A session that pins its own `serverIds` defeats
 *     that marker — the continuation looks like an ordinary `serverIds` turn,
 *     resolves no host and runs the EMULATED engine on a session established on
 *     a harness. The splice is invisible from the transcript, and turn two is
 *     too late to notice, so the shape is refused where it would be CREATED.
 *     The escapes are both lossless: `environmentId` pins a host durably, and
 *     `hostId` alone plus per-turn `allowedServerIds` narrows the same set.
 */

export function resolveChatSessionEngine(args: {
  /** Server-fetched host, or absent for a bare `serverIds` turn. */
  hostTarget?: ChatSessionHostTarget;
  /** The turn's RESOLVED model definition (id + provider), never the raw pin. */
  model: {
    id: string;
    provider?: string;
    /**
     * `false` when the host's saved selection routes the turn OFF MCPJam
     * credits (`withSelectionRouting`): the harness gate must see it, or a
     * harness would run an own-key model on MCPJam's lease.
     */
    hosted?: boolean;
    supportedReasoningEfforts?: readonly string[];
  };
  /** The server set this turn will actually connect. */
  hasSelectedMcpServers: boolean;
  /** The turn's effective tool policy, exactly as the route will apply it. */
  toolPolicy: {
    toolMode: "read_only" | "auto";
    allowedTools?: string[];
    maxToolCalls?: number;
  };
  /**
   * Does this SESSION pin a server target of its own (`serverIds` in
   * `resumeConfig`)?
   *
   * Not a property of the turn — a property of what a LATER turn will be able
   * to resolve without the caller's help. See the unpinnable-host rule above.
   */
  sessionPinsOwnServerIds: boolean;
  /**
   * The effort this turn will run at when it is not the host's saved one (the
   * request's own, or the one the session pinned). Wins over the host's, like
   * `/stream` prefers a top-level effort over a selection — so a typed effort
   * on a harness host is refused up front instead of dropped.
   */
  reasoningEffort?: ModelReasoningEffort;
  /**
   * The selection that decides this turn's rail (the host's saved one, for
   * this model). An org connection on the harness's own vendor runs the
   * harness on the organization's key instead of being refused.
   */
  selection?: RequestedModelSelection;
}): ChatSessionEngineResult {
  // A client running a vendor's agent loop keeps MCPJam's MCP client in the
  // loop, which this route has never driven. Refused rather than run on the
  // emulated engine under that client's name.
  const agentLoop = args.hostTarget?.runtimeConfig.agentLoop;
  const harness = harnessOfRuntimeConfig(args.hostTarget?.runtimeConfig);
  const refuseApp = (id: AppHarness): ChatSessionEngineResult => ({
    ok: false,
    harness: id,
    kind: "surface-unsupported",
    reason: HARNESS_DESCRIPTORS[id].unavailableOn.api,
  });
  if (isAppHarness(agentLoop)) return refuseApp(agentLoop);
  if (isAppHarness(harness)) return refuseApp(harness);
  if (isHarness(agentLoop)) {
    return {
      ok: false,
      harness: agentLoop,
      kind: "surface-agent-loop",
      reason: `The API can't run this client's ${
        getHarnessAdapter(agentLoop).displayName
      } agent yet. Use the client in the Playground, or choose a different client.`,
    };
  }
  if (!harness || !args.hostTarget)
    return { ok: true, engine: { kind: "emulated" } };
  const hostConfig = args.hostTarget.runtimeConfig;
  const name = getHarnessAdapter(harness).displayName;

  // The host's switch as an API turn applies it: off, so nothing pauses a
  // synchronous turn that has nobody to ask.
  const requireToolApproval = appliedToolApproval(
    "api",
    hostConfig.requireToolApproval,
  );

  const hostEffort =
    args.reasoningEffort ??
    selectionReasoningEffort(hostSelectionForModel(hostConfig, args.model.id));

  const availability = checkHarnessRuntimeAvailable({
    harnessId: harness,
    surface: "api",
    requireToolApproval,
    hasSelectedMcpServers: args.hasSelectedMcpServers,
    model: args.model,
    // The same tri-state read the eval and swarm gates make: `invalid` is
    // treated exactly like `on`, because a malformed enterprise policy must
    // never be MORE permissive than a valid one.
    xaaEnterprisePolicyOn:
      readXaaEnterprisePolicy(hostConfig.mcpProfile).kind !== "off",
    // An API chat turn is chat: an unverified harness × model pair runs, and
    // the verdict's reason comes back as `warning`.
    purpose: "chat",
    // The host's saved effort, when its selection names the model this turn
    // runs. A harness that cannot apply it refuses the turn instead of running
    // without it.
    ...(hostEffort !== undefined ? { reasoningEffort: hostEffort } : {}),
    ...(args.selection ? { selection: args.selection } : {}),
  });
  if (!availability.ok) {
    return {
      ok: false,
      harness,
      kind: availability.kind,
      reason: availability.reason,
    };
  }

  // SECOND, because a session shape cannot be fixed by anything in the next
  // request. The engine must survive turn TWO: a host reached by pointer is
  // re-resolved from the body every turn, so a session that pins its own
  // `serverIds` can be continued without one, resolve no host at all, and
  // append an emulated turn to a harness transcript — the failure this whole
  // module exists to make impossible. This is the only point where both facts
  // are known; the continuation cannot tell a harness-established session from
  // an ordinary `serverIds` one, because nothing durable says so.
  if (args.hostTarget.source === "host" && args.sessionPinsOwnServerIds) {
    return {
      ok: false,
      harness,
      kind: "surface-unpinnable-host",
      reason:
        `this session pins its own serverIds, and hostId cannot be pinned ` +
        `alongside them — so a later turn that omitted hostId would run the ` +
        `emulated engine on a session established on the ${name} harness, and ` +
        "nothing in the transcript would say where the engine changed. Target " +
        "an environmentId instead (an environment pins its own host, on every " +
        "turn including continuations), or send hostId ALONE and narrow the " +
        "host's servers per turn with allowedServerIds",
    };
  }

  const unenforceable: string[] = [];
  if (
    args.toolPolicy.toolMode !== "auto" &&
    harnessToolPolicyLaunchRefusal({ hasToolPolicy: true, harness })
  ) {
    unenforceable.push("toolMode");
  }
  if (args.toolPolicy.allowedTools !== undefined) {
    unenforceable.push("allowedTools");
  }
  if (args.toolPolicy.maxToolCalls !== undefined) {
    unenforceable.push("maxToolCalls");
  }
  if (unenforceable.length > 0) {
    return {
      ok: false,
      harness,
      kind: "surface-tool-policy",
      reason:
        `the ${name} harness builds its own MCP tool set inside its sandbox, ` +
        `so this turn's ${unenforceable.join(", ")} could not be applied to ` +
        "it. The turn was refused rather than run with the whole tool surface " +
        "live while the response still reported the narrowing. Send " +
        'toolMode: "auto" with no allowedTools/maxToolCalls to run the real ' +
        "runtime, or target a non-harness host. allowedServerIds still " +
        "applies — it narrows the server set the harness is given",
    };
  }

  return {
    ok: true,
    engine: { kind: "harness", harness, hostId: args.hostTarget.hostId },
    ...(availability.warning ? { warning: availability.warning } : {}),
  };
}

/**
 * The LAST line of defence: a harness that reached dispatch must be on an
 * engine that can actually run it.
 *
 * `runAssistantTurn` throws on an ineligible harness model rather than run the
 * emulated engine, but `resolveTurnRuntime` can also hand back a DIRECT
 * (local-BYOK) runtime, which drops `harness` on the floor entirely — the turn
 * would answer 200 and be attributed to a runtime it never touched.
 *
 * The preflight above should have caught both (a BYOK model is not an
 * MCPJam-hosted one, and the shared gate refuses it), so reaching this is a
 * bug rather than a configuration. It still refuses out loud instead of
 * emulating, because "we thought this was unreachable" is not a reason to ship
 * the wrong answer.
 */
export function assertHarnessDispatchable(args: {
  engine: ChatSessionEngine;
  runtimeKind: "hosted" | "direct";
}): void {
  if (args.engine.kind !== "harness") return;
  if (args.runtimeKind === "hosted") return;
  throw new WebRouteError(
    422,
    ErrorCode.FEATURE_NOT_SUPPORTED,
    `The ${
      getHarnessAdapter(args.engine.harness).displayName
    } client cannot use a locally hosted model. Choose an MCPJam model or a supported organization connection.`,
    { reason: "HARNESS_UNAVAILABLE", harness: args.engine.harness },
  );
}

/**
 * `toolMode`'s exclusions as the per-server snapshot a harness turn enforces
 * where each MCP call runs: sealed into the proxy token, checked by the
 * forwarder, and gated in-process on host-executed tools. Built from the same
 * listing the emulated engine's exclusions came from, so both engines refuse
 * the same tools; a tool that appears later is refused too, since the mode
 * was decided on what the turn listed, and a server with no listing has every
 * call refused.
 */
export function toolModeHarnessPolicy(
  serverIds: readonly string[],
  listed:
    | ReadonlyArray<{
        serverId: string;
        tools: ReadonlyArray<{ name?: unknown; annotations?: unknown }>;
      }>
    | undefined,
  excluded: readonly string[],
): Record<string, ToolPolicySnapshot> {
  const excludedNames = new Set(excluded);
  return Object.fromEntries(
    serverIds.map((serverId) => {
      const tools =
        listed?.find((entry) => entry.serverId === serverId)?.tools ?? [];
      const known: string[] = [];
      const denied: ToolPolicySnapshot["denied"] = {};
      for (const tool of tools) {
        if (typeof tool.name !== "string") continue;
        known.push(tool.name);
        if (!excludedNames.has(tool.name)) continue;
        const annotations =
          tool.annotations && typeof tool.annotations === "object"
            ? (tool.annotations as Record<string, unknown>)
            : undefined;
        denied[tool.name] = {
          reason: "readOnlyModeUnclassified",
          classification: classifyToolSafety(annotations),
        };
      }
      const snapshot: ToolPolicySnapshot = {
        mode: "readOnly",
        denied,
        known,
        unknownTool: "deny",
      };
      return [serverId, snapshot];
    }),
  );
}

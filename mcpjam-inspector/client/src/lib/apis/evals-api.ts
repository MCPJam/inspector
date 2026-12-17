import { API_ENDPOINTS } from "@/components/evals/constants";
import { readMockRunSignInRefusal } from "@/shared/mock-sign-in-refusal";
import type { TestStep } from "@/shared/steps";
import { isHostedMode, runByMode } from "@/lib/apis/mode-client";
import { attachToolMetadata } from "@/lib/apis/tool-metadata";
import {
  buildHostedEvalServerBatchRequest,
  buildServerBatchRequest,
} from "@/lib/apis/web/context";
import { listHostedTools } from "@/lib/apis/web/tools-api";
import { authFetch } from "@/lib/session-token";
import { notifyMCPJamLimitError } from "@/lib/mcpjam-limit";
import { EvalServerConnectionError } from "@/lib/eval-launch-reason";
import {
  currentBillingErrorContext,
  trackEvalLaunchRefusal,
} from "@/lib/billing-error-telemetry";
import {
  aiLaunchProblemsOf,
  type AiLaunchProblem,
} from "@/lib/ai-launch-problems";
import { ConvexError, type Value } from "convex/values";
import type { EvalStreamEvent } from "@/shared/eval-stream-events";
import type { PromptTurn } from "@/shared/steps";
import type { EvalMatchOptions } from "@/shared/eval-matching";

import type { JourneyCapability, JourneyRunSelection } from "@/lib/evals/journey-run-selection";

export const EVALS_API_ENDPOINTS = {
  local: {
    run: "/api/mcp/evals/run",
    generateTests: "/api/mcp/evals/generate-tests",
    generateNegativeTests: "/api/mcp/evals/generate-negative-tests",
    runTestCase: "/api/mcp/evals/run-test-case",
    streamTestCase: "/api/mcp/evals/stream-test-case",
    replayRun: "/api/mcp/evals/replay-run",
  },
  hosted: {
    run: "/api/web/evals/run",
    generateTests: "/api/web/evals/generate-tests",
    generateNegativeTests: "/api/web/evals/generate-negative-tests",
    runTestCase: "/api/web/evals/run-test-case",
    streamTestCase: "/api/web/evals/stream-test-case",
    replayRun: "/api/web/evals/replay-run",
  },
} as const;

type JsonRecord = Record<string, unknown>;
type EvalRequestWithServers = {
  projectId?: string | null;
  serverIds: string[];
};

type ToolListResponse = {
  tools: Array<{
    name: string;
    description?: string;
    inputSchema?: unknown;
    serverId?: string;
    /** Tool `_meta` — carries the widget UI markers (ui.resourceUri /
     *  openai/outputTemplate) used to detect widget-rendering tools. */
    _meta?: Record<string, unknown>;
  }>;
};

type RunEvalsRequest = EvalRequestWithServers & {
  manualSkills?: { serverId: string; excludedUris: string[] };
  idempotencyKey?: string;
  suiteId?: string;
  runAccounts?: import("@/lib/evals/eval-accounts").SharedEvalAccountSelection[];
  suiteName?: string;
  suiteDescription?: string;
  tests: Array<Record<string, unknown>>;
  storageServerIds?: string[];
  modelApiKeys?: Record<string, string>;
  convexAuthToken?: string | null;
  notes?: string;
  passCriteria?: {
    minimumPassRate: number;
  };
  /**
   * True for suite reruns of already-persisted cases. Tells the server to
   * skip the per-case upsert path so suite-default-derived wire fields
   * (substituted models, merged advancedConfig) don't get baked into
   * per-case overrides.
   */
  suiteRerun?: boolean;
  /**
   * Narrow the run to these cases. The server filters the snapshot and the
   * cap-math to them, so a one-case run of a large suite is not rejected by
   * the suite's total cap.
   *
   * This is what "Run test" on one case uses. A quick run cannot be judged —
   * every judge surface is keyed by `suiteRunId`, which a quick run has none
   * of — so the only way to ask "did it accomplish the goal?" is to run the
   * case as a suite run narrowed to it.
   */
  caseIds?: string[];
  /**
   * Transient per-run iteration count (1-10). Server overlays `runs` on
   * every test case in the run snapshot; persisted `EvalCase.runs`
   * default is not mutated.
   */
  iterationOverride?: number;
  ephemeralEnvironment?: boolean;
  /**
   * One-off match-option override applied to every iteration of this run
   * (layered on top of suite default + case override). Does not mutate
   * persisted suite/case records.
   */
  matchOptionsOverride?: EvalMatchOptions;
  /**
   * Scope this run to a single host attached to the suite. The backend
   * snapshots the host's current config and derives the run's server
   * environment from it. When the suite has multiple host attachments,
   * the UI makes one parallel request per host.
   */
  namedHostId?: string;
  /**
   * When true on a suiteRerun, explicitly re-derives suite.hostConfigId
   * from the request's server list. Without this flag, plain reruns leave
   * the frozen snapshot untouched so newly connected servers can't
   * silently contaminate existing suites.
   */
  refreshSnapshot?: boolean;
  /**
   * Client-generated UUID set on every per-host POST when a multi-host
   * eval launch fans out (N > 1). Persisted on the resulting
   * `testSuiteRun` rows so the UI can group sibling runs into a single
   * parent row. Absent on single-host launches and legacy runs.
   */
  runGroupId?: string;
  /**
   * Project-environment launch: one POST per attached environment on a
   * Run-all fan-out, always sent explicitly (even single-env). The request
   * carries NO usable serverIds for these runs — the Inspector server
   * resolves the environment's closed server set authoritatively and pins
   * the resolved revision into the run. Must be declared at every wire
   * boundary or it is silently stripped.
   */
  environmentId?: string;
  /** `frozen` replays recorded tool calls with no model; absent is live. */
  mode?: "frozen";
};

export type RunTestCaseRequest = EvalRequestWithServers & {
  testCaseId: string;
  runAccounts?: import("@/lib/evals/eval-accounts").SharedEvalAccountSelection[];
  /**
   * Environment quick run: the server runs this environment's model, client
   * and servers, so the request carries no `model`/`provider`, host or
   * servers of its own (and `serverIds` is `[]`).
   */
  environmentId?: string;
  /** One per target per Run click; a retried request replays. */
  idempotencyKey?: string;
  /** Legacy runs only. */
  model?: string;
  provider?: string;
  compareRunId?: string;
  skipLastMessageRunUpdate?: boolean;
  retryTarget?: {
    hostId: string;
    modelId: string;
    venue: "hosted" | "local";
    revision?: number;
  };
  modelApiKeys?: Record<string, string>;
  convexAuthToken?: string | null;
  testCaseOverrides?: {
    query?: string;
    expectedToolCalls?: Array<unknown>;
    isNegativeTest?: boolean;
    runs?: number;
    expectedOutput?: string;
    promptTurns?: Array<{
      id: string;
      prompt: string;
      expectedToolCalls: Array<{
        toolName: string;
        arguments: Record<string, unknown>;
      }>;
      expectedOutput?: string;
    }>;
    steps?: Array<unknown>;
    advancedConfig?: Record<string, unknown>;
    matchOptions?: EvalMatchOptions;
    predicates?: Record<string, unknown>;
  };
  /** One-off run override; does not persist on the case. */
  matchOptionsOverride?: EvalMatchOptions;
  /**
   * Scope this single-case run to one attached host. The server resolves the
   * host config through the same path suite runs use.
   */
  namedHostId?: string;
  /**
   * One-off, per-Run override for the suite's hostConfig. Edited live in
   * the test case editor's host header. Recorded on the iteration
   * snapshot so the trace shows which config the run actually used.
   *
   * Subset of HostConfigInputV2 — only the fields the run uses (or could
   * use). model / system prompt / temperature stay routed via
   * `advancedConfig` to avoid two paths to the same field.
   */
  hostConfigOverride?: {
    hostStyle?: string;
    hostContext?: Record<string, unknown>;
    clientCapabilities?: Record<string, unknown>;
    hostCapabilitiesOverride?: Record<string, unknown>;
    chatUiOverride?: Record<string, unknown>;
    mcpProfile?: Record<string, unknown>;
    connectionDefaults?: {
      headers?: Record<string, string>;
      requestTimeout?: number;
    };
  };
};

/**
 * Optional attachment metadata threaded into the backend eval-generation
 * endpoint. When the caller provides this, the LLM scopes the generated
 * cases to the named server attachment and (for ≥2 servers) the prompt
 * requires at least one explicit cross-server case. `resolvedServerNames`
 * carries runtime server identifiers, not Convex doc ids.
 */
export type ServerAttachmentInput = {
  id?: string;
  name?: string;
  resolvedServerNames: string[];
};

/**
 * Per-bucket case counts for configurable generation. Field names mirror the
 * backend `CaseMix`; omitted buckets inherit the backend's default mix.
 */
export type CaseMixInput = {
  simple?: number;
  multiTool?: number;
  multiTurn?: number;
  complex?: number;
  negative?: number;
};

/** Optional generation knobs forwarded to the backend generate endpoint. */
export type GenerationOptions = {
  testSet?: "quick" | "comprehensive";
  toolCoverage?: "read-only" | "read-write";
  caseMix?: CaseMixInput;
  varyUserStyles?: boolean;
  /** User-authored direction for a follow-up generation pass. */
  refinement?: string;
};

type GenerateTestsRequest = EvalRequestWithServers & {
  convexAuthToken?: string | null;
  /**
   * Generate against this environment's eval server set (its server group
   * plus pinned plugin servers), resolved server-side; `serverIds` is `[]`.
   */
  environmentId?: string;
  serverAttachment?: ServerAttachmentInput;
  generationOptions?: GenerationOptions;
};

export type GeneratedEvalTestCase = {
  title: string;
  query: string;
  runs: number;
  expectedToolCalls: Array<{
    toolName: string;
    arguments: Record<string, unknown>;
  }>;
  isNegativeTest?: boolean;
  scenario?: string;
  expectedOutput?: string;
  promptTurns?: PromptTurn[];
  /**
   * Authored steps, present when the backend produced the Wave-0 case shape.
   * They are the case, not a projection of it — persist them verbatim rather
   * than rebuilding from the legacy fields beside them.
   */
  steps?: TestStep[];
};

export type GenerateEvalTestsResponse = {
  success: boolean;
  tests: GeneratedEvalTestCase[];
  evalTests?: GeneratedEvalTestCase[];
};

export function getEvalApiEndpoints() {
  return isHostedMode()
    ? EVALS_API_ENDPOINTS.hosted
    : EVALS_API_ENDPOINTS.local;
}

export function buildEvalServerBatchPayload(serverNames: string[]) {
  if (isHostedMode()) {
    return buildHostedEvalServerBatchRequest(serverNames);
  }

  return {
    serverIds: serverNames,
    serverNames,
  };
}

export function buildEvalConvexAuthPayload(convexAuthToken: string) {
  return isHostedMode() ? {} : { convexAuthToken };
}

function mergeHostedServerBatch<
  T extends EvalRequestWithServers & { convexAuthToken?: string | null },
>(
  request: T,
): Omit<T, "serverIds" | "convexAuthToken"> &
  ReturnType<typeof buildServerBatchRequest> {
  const hostedBatch = buildServerBatchRequest(request.serverIds);
  const {
    convexAuthToken: _convexAuthToken,
    serverIds: _serverIds,
    ...requestWithoutConvexAuthToken
  } = request;

  return {
    ...requestWithoutConvexAuthToken,
    ...hostedBatch,
  };
}

/**
 * Billing/entitlement caps (HTTP 402): the server forwards the original
 * ConvexError payload on `details` (code "billing_limit_reached" /
 * "billing_feature_not_included"). Rethrow it as a ConvexError so the shared
 * billing helpers (`extractBillingErrorPayload` / `getBillingErrorMessage`)
 * render the upgrade message + reset time instead of a generic failure. Shared
 * by the buffered (`postEvalRequest`) and streamed (`streamEvalTestCase`) eval
 * paths so single-case compare runs surface the same billing UX. No-op unless
 * the payload is a billing cap.
 *
 * Exported because the replay endpoint is called with a hand-rolled fetch
 * rather than `postEvalRequest`: without this the raw response body is thrown
 * whole, and the billing parser reads the outer envelope (`BILLING_LIMIT_
 * REACHED`) instead of the payload nested under `details` — so a cap there
 * looked like an ordinary failure.
 */
export function rethrowIfBillingError(errorBody: unknown): void {
  const billingPayload = (
    errorBody as { details?: { code?: unknown } } | null | undefined
  )?.details;
  if (
    billingPayload &&
    typeof billingPayload === "object" &&
    ((billingPayload as { code?: unknown }).code === "billing_limit_reached" ||
      (billingPayload as { code?: unknown }).code ===
        "billing_feature_not_included")
  ) {
    throw new ConvexError(billingPayload as Value);
  }
}

async function postEvalRequest<TResponse>(
  path: string,
  payload: JsonRecord,
): Promise<TResponse> {
  // A refusal belongs to the organization in view when the request started.
  const launchedFrom = currentBillingErrorContext();
  const response = await authFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // ignored
  }

  if (!response.ok) {
    const errorBody = body as
      | {
          message?: unknown;
          error?: unknown;
          code?: unknown;
          details?: {
            reason?: unknown;
            rule?: unknown;
            recovery?: unknown;
            serverId?: unknown;
            serverName?: unknown;
            cause?: unknown;
          };
        }
      | null
      | undefined;
    const message =
      typeof errorBody?.message === "string"
        ? errorBody.message
        : typeof errorBody?.error === "string"
          ? errorBody.error
          : `Request failed (${response.status})`;

    const limitKind = (errorBody as { limitKind?: unknown } | null | undefined)
      ?.limitKind;
    notifyMCPJamLimitError({
      code: typeof errorBody?.code === "string" ? errorBody.code : undefined,
      details: body,
      message,
      limitKind:
        limitKind === "total" || limitKind === "concurrency"
          ? limitKind
          : undefined,
    });
    rethrowIfBillingError(errorBody);
    // Carry the route's machine-readable `code` onto the Error. The message
    // alone can't be branched on (it's prose the server may reword), and the
    // eval fan-out summarises failures per plan — without this, a launch
    // rejected by the environment-drift 409
    // (ENVIRONMENT_REVISION_CONFLICT) is indistinguishable from any other
    // failure. Purely additive: `message` is unchanged.
    const details = errorBody?.details;
    const failedServer = details?.serverName ?? details?.serverId;
    const error =
      errorBody?.code === "SERVER_UNREACHABLE" && typeof failedServer === "string"
        ? new EvalServerConnectionError(
            message,
            [failedServer],
            typeof details?.cause === "string" ? details.cause : undefined,
          )
        : new Error(message);
    if (typeof errorBody?.code === "string") {
      (error as Error & { code?: string }).code = errorBody.code;
    }
    // A launch the organization's AI key policy refused lists every
    // dependency that can't run on its providers; keep the list so the run
    // sheet can show all of them, not only the summary sentence.
    const problems = aiLaunchProblemsOf(body);
    if (problems.length > 0) {
      (error as Error & { problems?: AiLaunchProblem[] }).problems = problems;
    }
    // Why the route refused, and by which rule, so the run sheet can offer
    // that reason's fix.
    if (typeof details?.reason === "string") {
      (error as Error & { reason?: string }).reason = details.reason;
      trackEvalLaunchRefusal(details.reason, launchedFrom);
    }
    if (typeof details?.rule === "string") {
      (error as Error & { rule?: string }).rule = details.rule;
    }
    // A credit refusal's next step, so the sheet offers it instead of a sentence.
    if (details?.recovery !== undefined) {
      (error as Error & { recovery?: unknown }).recovery = details.recovery;
    }
    // A mock whose sign-in the person must fix, so the sheet can offer Sign in.
    const mockSignIn = readMockRunSignInRefusal(details);
    if (mockSignIn) Object.assign(error, { mockSignIn });
    throw error;
  }

  return body as TResponse;
}

export async function listEvalTools(
  request: EvalRequestWithServers,
): Promise<ToolListResponse> {
  if (request.serverIds.length === 0) {
    return { tools: [] };
  }

  return runByMode({
    local: () =>
      postEvalRequest<ToolListResponse>(API_ENDPOINTS.LIST_TOOLS, {
        serverIds: request.serverIds,
      }),
    hosted: async () => {
      const toolsByServer = await Promise.all(
        request.serverIds.map(async (serverNameOrId) => {
          const response = attachToolMetadata(
            await listHostedTools({ serverNameOrId }),
          );
          return (response.tools ?? []).map((tool: any) => ({
            ...tool,
            serverId: serverNameOrId,
          }));
        }),
      );

      return {
        tools: toolsByServer.flat(),
      };
    },
  });
}

export async function runPinnedJourney(
  projectId: string,
  selection: JourneyRunSelection,
  idempotencyKey: string,
  reviewedCapability: JourneyCapability,
): Promise<string> {
  if (!isHostedMode()) {
    throw new Error("Open this Journey on hosted MCPJam to run it.");
  }
  const result = await postEvalRequest<{
    success?: boolean;
    suiteId?: string;
    runId?: string;
  }>(EVALS_API_ENDPOINTS.hosted.run, {
    ...selection,
    projectId,
    tests: [],
    suiteRerun: true,
    idempotencyKey,
    reviewedCapability,
  });
  if (!result?.success || result.suiteId !== selection.suiteId || !result.runId) {
    throw new Error("Couldn’t confirm the run. Select Check for run to look it up.");
  }
  return result.runId;
}

export async function runEvals(request: RunEvalsRequest): Promise<any> {
  return runByMode({
    local: () =>
      postEvalRequest(EVALS_API_ENDPOINTS.local.run, request as JsonRecord),
    hosted: () => {
      return postEvalRequest(EVALS_API_ENDPOINTS.hosted.run, {
        ...mergeHostedServerBatch(request),
        storageServerIds: request.storageServerIds ?? request.serverIds,
      } as JsonRecord);
    },
  });
}

export async function runEvalTestCase(
  request: RunTestCaseRequest,
): Promise<any> {
  return runByMode({
    local: () =>
      postEvalRequest(
        EVALS_API_ENDPOINTS.local.runTestCase,
        request as JsonRecord,
      ),
    hosted: () =>
      postEvalRequest(
        EVALS_API_ENDPOINTS.hosted.runTestCase,
        mergeHostedServerBatch(request) as JsonRecord,
      ),
  });
}

export async function generateEvalTests(
  request: GenerateTestsRequest,
): Promise<GenerateEvalTestsResponse> {
  return runByMode({
    local: () =>
      postEvalRequest(
        EVALS_API_ENDPOINTS.local.generateTests,
        request as JsonRecord,
      ),
    hosted: () =>
      postEvalRequest(
        EVALS_API_ENDPOINTS.hosted.generateTests,
        mergeHostedServerBatch(request) as JsonRecord,
      ),
  });
}

export async function generateNegativeEvalTests(
  request: GenerateTestsRequest,
): Promise<GenerateEvalTestsResponse> {
  return runByMode({
    local: () =>
      postEvalRequest(
        EVALS_API_ENDPOINTS.local.generateNegativeTests,
        request as JsonRecord,
      ),
    hosted: () =>
      postEvalRequest(
        EVALS_API_ENDPOINTS.hosted.generateNegativeTests,
        mergeHostedServerBatch(request) as JsonRecord,
      ),
  });
}

export async function streamEvalTestCase(
  request: RunTestCaseRequest,
  onEvent: (event: EvalStreamEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const endpoint = isHostedMode()
    ? EVALS_API_ENDPOINTS.hosted.streamTestCase
    : EVALS_API_ENDPOINTS.local.streamTestCase;

  const payload = isHostedMode()
    ? (mergeHostedServerBatch(request) as JsonRecord)
    : (request as JsonRecord);

  const response = await authFetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    let errorMessage = `Request failed (${response.status})`;
    let errorBody: unknown = null;
    let errorText = "";
    try {
      errorText = await response.text();
      errorBody = errorText ? JSON.parse(errorText) : null;
      if (
        errorBody &&
        typeof errorBody === "object" &&
        typeof (errorBody as { error?: unknown }).error === "string"
      ) {
        errorMessage = (errorBody as { error: string }).error;
      } else if (
        errorBody &&
        typeof errorBody === "object" &&
        typeof (errorBody as { message?: unknown }).message === "string"
      ) {
        errorMessage = (errorBody as { message: string }).message;
      }
    } catch {
      if (errorText) {
        errorBody = errorText;
      }
    }
    const limitKindRaw =
      errorBody && typeof errorBody === "object"
        ? (errorBody as { limitKind?: unknown }).limitKind
        : undefined;
    notifyMCPJamLimitError({
      code:
        errorBody &&
        typeof errorBody === "object" &&
        typeof (errorBody as { code?: unknown }).code === "string"
          ? (errorBody as { code: string }).code
          : undefined,
      details: errorBody ?? errorText,
      message: errorMessage,
      limitKind:
        limitKindRaw === "total" || limitKindRaw === "concurrency"
          ? limitKindRaw
          : undefined,
    });
    // Plan quotas are excluded by the credit classifier and retain their
    // existing eval-iteration upgrade flow.
    rethrowIfBillingError(errorBody);
    throw new Error(errorMessage);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("No response body for streaming");
  }

  const decoder = new TextDecoder();
  let buffer = "";
  const limitRunId = crypto.randomUUID();
  const emitSseLine = (line: string) => {
    const trimmedLine = line.trim();
    if (!trimmedLine.startsWith("data: ")) {
      return;
    }
    const data = trimmedLine.slice(6).trim();
    if (!data || data === "[DONE]") {
      return;
    }
    try {
      const event = JSON.parse(data) as EvalStreamEvent;
      if (event.type === "error") {
        // Best-effort recovery of structured limitKind from JSON-shaped
        // details so the concurrency carve-out is honored on the SSE
        // error path. Untouched if details aren't JSON.
        let limitKind: "total" | "concurrency" | undefined;
        if (typeof event.details === "string") {
          try {
            const parsed = JSON.parse(event.details);
            if (parsed && typeof parsed === "object") {
              const value = (parsed as { limitKind?: unknown }).limitKind;
              if (value === "total" || value === "concurrency") {
                limitKind = value;
              }
            }
          } catch {
            // not JSON; ignore
          }
        }
        notifyMCPJamLimitError({
          runId: limitRunId,
          details: event.details,
          message: event.message,
          limitKind,
        });
      }
      onEvent(event);
    } catch {
      // ignore malformed lines
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";

      for (const line of lines) {
        emitSseLine(line);
      }
    }

    buffer += decoder.decode();
    for (const line of buffer.split("\n")) {
      emitSseLine(line);
    }
  } finally {
    try {
      reader.releaseLock?.();
    } catch {
      // ignore
    }
  }
}

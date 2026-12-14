import { refreshAuthorization } from "../oauth/browser-auth.js";
import { captureConformanceRun } from "../telemetry.js";
import {
  captureOpenAIProfile,
  findOpenAIProfileTool,
} from "../openai-profile/capture.js";
import { randomInt } from "node:crypto";
import { decideConformanceOutcome } from "../conformance-outcome.js";
import {
  DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
  getConformanceAuthCodeDynamicRegistrationMetadata,
  getConformanceClientCredentialsDynamicRegistrationMetadata,
} from "../oauth/client-identity.js";
import { createOAuthStateMachine } from "../oauth/state-machines/factory.js";
import { validateAuthorizationResponseIssuer } from "../oauth/state-machines/debug-oauth-2026-07-28.js";
import { classifyUnauthenticatedProbe } from "../oauth/state-machines/shared/challenges.js";
import { responseFailureFindingKey } from "../oauth/state-machines/shared/response-error.js";
import { isLoopbackOAuthUrl } from "../oauth/ssrf-guard.js";
import {
  getStepInfo,
  type OAuthStepInfo,
} from "../oauth/state-machines/shared/step-metadata.js";
import {
  EMPTY_OAUTH_FLOW_STATE,
  type HttpHistoryEntry,
  type OAuthFlowState,
  type OAuthHttpRequest,
  type OAuthHttpResponse,
} from "../oauth/state-machines/types.js";
import { resolveResourceIndicatorValue } from "../oauth/resource-policy.js";
import { performClientCredentialsGrant } from "./auth-strategies/client-credentials.js";
import { completeHeadlessAuthorization } from "./auth-strategies/headless.js";
import {
  createInteractiveAuthorizationSession,
  type InteractiveAuthorizationSession,
} from "./auth-strategies/interactive.js";
import {
  runDcrHttpRedirectUriCheck,
  runInvalidAuthorizeRedirectCheck,
  runInvalidClientCheck,
  runInvalidRedirectCheck,
} from "./checks/oauth-negative.js";
import { runInvalidTokenChecks } from "./checks/oauth-token-validation.js";
import { runTokenFormatCheck } from "./checks/oauth-token-format.js";
import { gradeAuthorizationServerMetadataIssuerMatch } from "./checks/oauth-as-metadata-issuer-match.js";
import { gradeAuthorizationServerMetadataJsonObject } from "./checks/oauth-as-metadata-json-object.js";
import { gradeAuthorizationServerMetadataStatus } from "./checks/oauth-as-metadata-status.js";
import {
  AUTHORIZATION_RESPONSE_SINGLE_CODE,
  gradeAuthorizationResponseCode,
} from "./checks/oauth-authorization-response-single-code.js";
import {
  TOKEN_RESPONSE_NO_STORE,
  gradeTokenResponseNoStore,
} from "./checks/oauth-token-response-no-store.js";
import {
  AUTHORIZATION_RESPONSE_SINGLE_STATE,
  gradeAuthorizationResponseState,
} from "./checks/oauth-authorization-response-single-state.js";
import { gradeAuthorizationServerMetadataContentType } from "./checks/oauth-as-metadata-content-type.js";
import {
  REFRESH_ROTATION_CONFIDENTIAL_CLIENT,
  REFRESH_ROTATION_NOT_REQUIRED_2025_03_26,
  runRefreshTokenRotationCheck,
  type RefreshedTokens,
} from "./checks/oauth-refresh-rotation.js";
import { runInsufficientScopeCheck } from "./checks/oauth-insufficient-scope.js";
import {
  runTokenAudienceCheck,
  TOKEN_AUDIENCE_NOT_REQUIRED_2025_03_26,
} from "./checks/oauth-token-audience.js";
import { gradeRecordedMetadata } from "./recorded-metadata.js";
import { gradeAuthorizationServerEndpoints } from "./checks/oauth-as-endpoints-https.js";
import {
  advertisedResource,
  gradeResourceServerUrls,
} from "./checks/oauth-resource-urls-https.js";
import {
  ISS_ADVERTISED_WHEN_SENT,
  gradeIssAdvertisedWhenSent,
} from "./checks/oauth-iss-advertised-when-sent.js";
import { oauthReadiness } from "./readiness.js";
import {
  buildUnauthenticatedMcpRequest,
  runUnauthenticatedChallengeCheck,
  runResourceMetadataChallengeCheck,
  runStaleSessionRejectionCheck,
} from "./checks/oauth-server-obligations.js";
import type { HttpServerConfig } from "../mcp-client-manager/index.js";
import { withEphemeralClient, listTools } from "../operations.js";
import {
  CONFORMANCE_CHECK_METADATA,
  OAUTH_TOKEN_VALIDATION_CHECK_ID,
  type ConformanceStepId,
  type ClientCredentialsResult,
  type ConformanceResult,
  type NormalizedOAuthConformanceConfig,
  type OAuthConformanceCheckId,
  type OAuthConformanceConfig,
  type OAuthConformanceCredentials,
  type OAuthRunOutcome,
  type OAuthSkipReason,
  type StepResult,
  type TrackedRequestFn,
  type TrackedRequestOptions,
  type VerificationResult,
} from "./types.js";
import { normalizeOAuthConformanceConfig } from "./validation.js";
import { findPublishedResourceMetadata } from "./published-resource-metadata.js";

// Profile verification is an active, contractually read-only probe, enabled
// after this run acquires a token. This runner has no provided-token mode.
// verification.profile.enabled=false opts out; no intrusive-probes gate applies.

type RunCollector = {
  attempts: HttpHistoryEntry[];
};

/** What post-auth verification found, for the run to report. */
interface SignInVerification {
  verification: VerificationResult;
  steps: StepResult[];
  /** A verification step failed, which fails the run. */
  failed: boolean;
  /** The sign-in token's profile, for the refresh check after the checks. */
  profileId?: string;
}

/** The profile check's refresh, which runs after the checks. */
interface ProfileRefreshVerification {
  step: StepResult;
  failed: boolean;
  /** The refreshed tokens, for the run to keep. */
  tokens?: Pick<OAuthFlowState, "accessToken" | "refreshToken">;
}

export interface OAuthConformanceRunnerDependencies {
  /** Negotiate the MCP wire for a composite Auto run once it can authenticate. */
  resolveAuthenticatedVersion?: (
    token: string
  ) => Promise<OAuthConformanceConfig["protocolVersion"] | undefined>;
  createInteractiveAuthorizationSession?: typeof createInteractiveAuthorizationSession;
  completeHeadlessAuthorization?: typeof completeHeadlessAuthorization;
  performClientCredentialsGrant?: typeof performClientCredentialsGrant;
  createDefaultRedirectUrl?: () => string;
}

function cloneEmptyFlowState(): OAuthFlowState {
  return {
    ...EMPTY_OAUTH_FLOW_STATE,
    httpHistory: [],
    infoLogs: [],
  };
}

function createDefaultRedirectUrl(): string {
  return `http://127.0.0.1:${randomInt(20000, 60000)}/callback`;
}

function normalizeResponseHeaders(headers: Headers): Record<string, string> {
  const normalized: Record<string, string> = {};
  headers.forEach((value, key) => {
    normalized[key.toLowerCase()] = value;
  });
  return normalized;
}

async function parseResponseBody(
  response: Response,
  readBody?: TrackedRequestOptions["readBody"]
): Promise<unknown> {
  const text = await (readBody ? readBody(response) : response.text());
  if (!text) {
    return undefined;
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (
    contentType.includes("application/json") ||
    contentType.includes("+json")
  ) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  return text;
}

function serializeRequestBody(
  body: OAuthHttpRequest["body"],
  headers: Record<string, string>
): BodyInit | undefined {
  if (body === undefined || body === null) {
    return undefined;
  }

  if (typeof body === "string" || body instanceof URLSearchParams) {
    return body;
  }

  const contentType =
    Object.entries(headers).find(
      ([key]) => key.toLowerCase() === "content-type"
    )?.[1] ?? "";

  if (contentType.includes("application/x-www-form-urlencoded")) {
    return new URLSearchParams(
      Object.entries(body as Record<string, string>).map(([key, value]) => [
        key,
        String(value),
      ])
    ).toString();
  }

  return JSON.stringify(body);
}

function resolveAttempts(
  collector: RunCollector,
  stateHistoryBefore: number,
  state: OAuthFlowState
): HttpHistoryEntry[] {
  if (collector.attempts.length > 0) {
    return collector.attempts;
  }

  return (state.httpHistory ?? []).slice(stateHistoryBefore);
}

function isConformanceCheckId(
  step: ConformanceStepId
): step is OAuthConformanceCheckId {
  return step in CONFORMANCE_CHECK_METADATA;
}

function resolveStepInfo(step: ConformanceStepId): OAuthStepInfo {
  if (isConformanceCheckId(step)) {
    return CONFORMANCE_CHECK_METADATA[step];
  }
  return getStepInfo(step);
}

const INVALID_CLIENT_TOKEN_FAILURE =
  /^Token request failed: \d{3}: invalid_client$/;

/**
 * The token endpoint refused the client itself (RFC 6749 §5.2
 * `invalid_client`): a wrong client ID or secret, or a secret that never
 * reached the request. The raw "Token request failed: 401 …" line reads as if
 * the user's own login failed, so lead with what to check and keep the
 * provider's code, endpoint and own reason under Details. Only a run that
 * sent a secret is pointed at it: a CIMD or public client sent none, so its
 * client ID and registration are what to check. `undefined` for any other
 * failure, which keeps its message as-is.
 */
function describeTokenClientRejection(
  message: string,
  tokenEndpoint: string | undefined,
  sentClientSecret: boolean
): StepResult["error"] | undefined {
  const key = responseFailureFindingKey(message);
  if (!key || !INVALID_CLIENT_TOKEN_FAILURE.test(key)) {
    return undefined;
  }
  return {
    message: sentClientSecret
      ? "The authorization server rejected this run's OAuth client credentials during token exchange. Verify the client ID and secret in server settings."
      : "The authorization server rejected this run's OAuth client during token exchange. Verify the client ID and how the client is registered.",
    details: [
      "Provider code: invalid_client",
      ...(tokenEndpoint ? [`Endpoint: ${tokenEndpoint}`] : []),
      // Already redacted and capped by describeTokenRequestFailure.
      `Provider response: ${message}`,
    ].join("\n"),
  };
}

function buildStepResult(
  step: StepResult["step"],
  status: StepResult["status"],
  durationMs: number,
  logs: StepResult["logs"],
  httpAttempts: StepResult["httpAttempts"],
  error?: StepResult["error"],
  warnings?: StepResult["warnings"]
): StepResult {
  const metadata = resolveStepInfo(step);
  return {
    step,
    title: metadata.title,
    summary: metadata.summary,
    status,
    durationMs,
    logs,
    http: httpAttempts[httpAttempts.length - 1],
    httpAttempts,
    error,
    ...(warnings?.length ? { warnings } : {}),
    teachableMoments: metadata.teachableMoments,
  };
}

/**
 * Does this server require authorization at all?
 *
 * Authorization is OPTIONAL in every MCP revision — "Authorization is
 * **OPTIONAL** for MCP implementations. When supported:" is byte-identical
 * from 2025-03-26 through 2026-07-28 — so every obligation the OAuth suite
 * asserts is conditional on the server having opted in. Running the flow
 * against a server that never opted in used to march into Protected Resource
 * Metadata discovery, 404, and report a hard failure.
 *
 * The probe is a tokenless MCP `initialize`, which is the discovery trigger
 * the spec itself defines ("Attempt unauthenticated MCP request" in the
 * 2025-11-25 and 2026-07-28 discovery diagrams; 2025-03-26 states the server
 * side outright: "When authorization is required and not yet proven by the
 * client, servers **MUST** respond with _HTTP 401 Unauthorized_").
 *
 * Deliberately NOT keyed on the challenge header: from 2025-11-25 onward
 * `WWW-Authenticate` is only one of two permitted discovery mechanisms — a
 * conformant server may return a bare 401 and serve the well-known URI
 * instead — so a missing header says nothing about whether auth is required.
 * Only the absence of a challenge does.
 *
 * `"required"` and `"inconclusive"` both run the suite. Only an unambiguous
 * 2xx yields `"not-required"`, and even that is scoped: it means the server
 * did not require authorization *for this request*. Authorization may still be
 * enforced on later ones, which is why the sibling
 * `oauth_unauthenticated_challenge` check calls a 2xx unverifiable rather than
 * a violation.
 */
type AuthorizationRequirement =
  "required" | "optional" | "not-required" | "inconclusive";

async function probeAuthorizationRequirement(
  config: NormalizedOAuthConformanceConfig,
  trackedRequest: TrackedRequestFn
): Promise<{ requirement: AuthorizationRequirement; detail: string }> {
  try {
    const response = await trackedRequest(
      buildUnauthenticatedMcpRequest(config)
    );

    if (response.status >= 200 && response.status < 300) {
      // SERVING ANONYMOUSLY IS NOT THE SAME AS HAVING NO AUTHORIZATION. A
      // lazy-authentication server answers the unauthenticated `initialize`,
      // serves its public tools, and asks for sign-in only on a protected
      // call — while still publishing Protected Resource Metadata for the
      // client that call sends to sign in. Authorization is OPTIONAL in the
      // spec, and this server has opted in, so its OAuth obligations apply:
      // discovery is graded rather than reported not-applicable.
      const prmUrl = await findPublishedResourceMetadata(
        config,
        trackedRequest
      );
      if (prmUrl) {
        return {
          requirement: "optional",
          detail: `the server answered a request without a token with HTTP ${response.status} and publishes Protected Resource Metadata at ${prmUrl}: anonymous access is allowed and OAuth is available`,
        };
      }
      return {
        requirement: "not-required",
        detail: `the server answered a request without a token with HTTP ${response.status} instead of challenging, and publishes no Protected Resource Metadata`,
      };
    }

    if (response.status === 401) {
      return {
        requirement: "required",
        detail:
          "the server challenged an unauthenticated request with HTTP 401",
      };
    }

    return {
      requirement: "inconclusive",
      detail: `the server answered a request without a token with HTTP ${response.status}`,
    };
  } catch (error) {
    // A transport failure says nothing about authorization. Fall through to
    // the flow so the real error surfaces there rather than being laundered
    // into "no auth required".
    return {
      requirement: "inconclusive",
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

/** The `scope` the sign-in's token response granted, when it named one. */
function readGrantedScope(tokenRequestStep: StepResult | undefined) {
  const body = tokenRequestStep?.http?.response?.body;
  if (typeof body !== "object" || body === null) return undefined;
  const scope = (body as { scope?: unknown }).scope;
  return typeof scope === "string" ? scope : undefined;
}

function buildSkippedStepResult(
  step: StepResult["step"],
  skipReason: OAuthSkipReason,
  message?: string
): StepResult {
  const result = buildStepResult(
    step,
    "skipped",
    0,
    [],
    [],
    message ? { message } : undefined
  );
  return { ...result, skipReason };
}

// The probe records that authorization is optional; S091 separately records
// why there is no authorization response to check.
function buildAuthNotRequiredStep(
  protocolVersion: string,
  detail: string,
  evidence?: Pick<StepResult, "durationMs" | "logs" | "httpAttempts" | "http">
): StepResult {
  return {
    ...buildSkippedStepResult(
      "request_without_token",
      "not-applicable",
      `Authorization is OPTIONAL in ${protocolVersion} and this server does not require it — ${detail}`
    ),
    ...evidence,
  };
}

/**
 * The run's verdict, from the shared vocabulary the other three suites use:
 * "nothing failed" is not "passed" when an applicable step could not run.
 * OAuth's own two states sit on top — a whole run the probe found
 * inapplicable (authorization is OPTIONAL), and a flow that never reached
 * completion, which is a failure regardless of per-step statuses. A skipped
 * step WITHOUT a `"could-not-run"` reason counts as inapplicable, so the
 * deliberate dedup-skips (a finding already owned by another check) and the
 * strategy-gated steps keep their existing verdicts.
 *
 * Exported for direct testing: no natural flow can currently produce a
 * could-not-run step while completing (the redirect URL always resolves), so
 * the incomplete branch is proven here rather than through a contrived flow.
 */
export function deriveOAuthRunOutcome(input: {
  steps: StepResult[];
  flowComplete: boolean;
  notApplicableReason?: string;
}): { outcome: OAuthRunOutcome; incompleteReason?: string } {
  if (input.notApplicableReason) {
    return { outcome: "not-applicable" };
  }
  if (!input.flowComplete) {
    return { outcome: "failed" };
  }
  const verdict = decideConformanceOutcome(
    input.steps.map((step) => ({
      id: step.step,
      status: step.status,
      ...(step.skipReason ? { skipReason: step.skipReason } : {}),
      ...(step.error?.message
        ? { error: { message: step.error.message } }
        : {}),
    }))
  );
  return verdict.outcome === "incomplete"
    ? { outcome: "incomplete", incompleteReason: verdict.incompleteReason }
    : { outcome: verdict.outcome };
}

function buildSummary(
  config: NormalizedOAuthConformanceConfig,
  steps: StepResult[],
  outcome: OAuthRunOutcome
): string {
  if (outcome === "not-applicable") {
    return "No login required: the server answered without a token.";
  }

  if (outcome === "passed") {
    return `OAuth conformance passed for ${config.serverUrl} (${config.protocolVersion}, ${config.registrationStrategy})`;
  }

  if (outcome === "incomplete") {
    const unrun = steps.filter(
      (step) => step.status === "skipped" && step.skipReason === "could-not-run"
    );
    return `OAuth conformance incomplete for ${config.serverUrl}: ${unrun.length} applicable step(s) could not run (${unrun
      .map((step) => step.step)
      .join(", ")}), so the run does not establish conformance`;
  }

  const failedSteps = steps.filter((step) => step.status === "failed");
  const firstFailure = failedSteps[0];
  if (!firstFailure) {
    return `OAuth conformance failed for ${config.serverUrl}`;
  }

  // The human title, not the raw step id: `request_resource_metadata` is an
  // internal identifier and should never be what a reader sees first.
  return `OAuth conformance failed at ${firstFailure.title}: ${firstFailure.error?.message || "Unknown error"}`;
}

function buildCredentials(
  state: OAuthFlowState
): OAuthConformanceCredentials | undefined {
  const credentials: OAuthConformanceCredentials = {
    ...(state.clientId ? { clientId: state.clientId } : {}),
    ...(state.clientSecret ? { clientSecret: state.clientSecret } : {}),
    ...(state.accessToken ? { accessToken: state.accessToken } : {}),
    ...(state.refreshToken ? { refreshToken: state.refreshToken } : {}),
    ...(state.tokenType ? { tokenType: state.tokenType } : {}),
    ...(state.expiresIn !== undefined ? { expiresIn: state.expiresIn } : {}),
  };

  return Object.keys(credentials).length > 0 ? credentials : undefined;
}

function mergeConformanceDynamicRegistration(
  config: NormalizedOAuthConformanceConfig,
  redirectUrl: string
): NormalizedOAuthConformanceConfig["client"]["dynamicRegistration"] {
  const defaults =
    config.auth.mode === "client_credentials"
      ? getConformanceClientCredentialsDynamicRegistrationMetadata()
      : getConformanceAuthCodeDynamicRegistrationMetadata();

  const merged = {
    ...defaults,
    ...config.client.dynamicRegistration,
  };

  if (config.auth.mode === "client_credentials") {
    delete merged.redirect_uris;
    delete merged.response_types;
  } else {
    merged.redirect_uris = config.client.dynamicRegistration?.redirect_uris ?? [
      redirectUrl,
    ];
    merged.response_types = config.client.dynamicRegistration
      ?.response_types ?? ["code"];
  }

  return merged;
}

export class OAuthConformanceTest {
  private readonly config: NormalizedOAuthConformanceConfig;
  private readonly deps: OAuthConformanceRunnerDependencies;
  private readonly suppressTelemetry: boolean;

  constructor(
    config: OAuthConformanceConfig,
    deps: OAuthConformanceRunnerDependencies = {}
  ) {
    this.config = normalizeOAuthConformanceConfig(config);
    this.deps = deps;
    // The normalized config drops it, so read it from the caller's config.
    this.suppressTelemetry = config.__suppressTelemetry === true;
  }

  async run(): Promise<ConformanceResult> {
    if (!this.suppressTelemetry)
      void captureConformanceRun("sdk", { suite: "oauth", mode: "single" });
    const startedAt = Date.now();
    const steps: StepResult[] = [];
    let state = cloneEmptyFlowState();
    let wireVersion = this.config.protocolVersion;
    let negotiatedVersion: typeof wireVersion | undefined;
    let versionVerificationGap: string | undefined;
    /** Post-auth verification, run right after sign-in. */
    let signInVerification: SignInVerification | undefined;
    let interactiveSession: InteractiveAuthorizationSession | undefined;
    let activeCollector: RunCollector | undefined;
    let metadataAttempts: HttpHistoryEntry[] = [];
    let redirectUrl: string | undefined;
    /** Set when the pre-flight probe finds the server requires no auth. */
    let notApplicableReason: string | undefined;
    let callbackCodeParameterCount: number | undefined;
    let successfulTokenResponse: OAuthHttpResponse | undefined;
    let callbackStateParameterCount: number | undefined;
    let endpointsHttps:
      ReturnType<typeof gradeAuthorizationServerEndpoints> | undefined;
    const metadataLandingUrls = new Map<string, string>();
    /** The authorization response, once the callback is reached. */
    let authorizationResponse: { iss?: string } | undefined;
    /** Set when the probe was challenged with a non-401 (a 403 + Bearer). */
    let nonCompliantChallengeStatus = false;

    const updateState = (updates: Partial<OAuthFlowState>) => {
      state = { ...state, ...updates };
    };
    const getState = () => state;
    type CheckVerdict = Pick<
      StepResult,
      "step" | "status" | "skipReason" | "durationMs" | "error" | "warnings"
    >;
    const recordOAuthCheck = async (
      fallbackStep: StepResult["step"],
      execute: () => Promise<CheckVerdict | CheckVerdict[]>
    ) => {
      this.config.signal?.throwIfAborted();
      const beforeHistory = state.httpHistory?.length ?? 0;
      activeCollector = { attempts: [] };

      try {
        const verdicts = await execute();
        const attempts = resolveAttempts(activeCollector, beforeHistory, state);
        for (const outcome of Array.isArray(verdicts) ? verdicts : [verdicts]) {
          const step = buildStepResult(
            outcome.step,
            outcome.status,
            outcome.durationMs,
            [],
            attempts,
            outcome.error,
            outcome.warnings
          );
          if (outcome.skipReason) step.skipReason = outcome.skipReason;
          steps.push(step);
        }
      } catch (error) {
        this.config.signal?.throwIfAborted();
        const attempts = resolveAttempts(activeCollector, beforeHistory, state);
        steps.push(
          buildStepResult(fallbackStep, "failed", 0, [], attempts, {
            message: error instanceof Error ? error.message : String(error),
            details: error,
          })
        );
      } finally {
        activeCollector = undefined;
      }
    };

    try {
      if (this.config.auth.mode === "interactive") {
        interactiveSession = await (
          this.deps.createInteractiveAuthorizationSession ??
          createInteractiveAuthorizationSession
        )({
          redirectUrl: this.config.redirectUrl,
        });
      }

      redirectUrl =
        interactiveSession?.redirectUrl ??
        this.config.redirectUrl ??
        (this.deps.createDefaultRedirectUrl ?? createDefaultRedirectUrl)();

      const trackedRequest: TrackedRequestFn = async (
        request,
        options = {}
      ) => {
        const historyEntry: HttpHistoryEntry = {
          step: state.currentStep,
          timestamp: Date.now(),
          request: {
            method: request.method,
            url: request.url,
            headers: request.headers,
            body: request.body,
          },
        };
        activeCollector?.attempts.push(historyEntry);

        const controller = new AbortController();
        const timeoutHandle = setTimeout(
          () => controller.abort(),
          this.config.stepTimeout
        );

        try {
          const response = await this.config.fetchFn(request.url, {
            method: request.method,
            headers: request.headers,
            body: serializeRequestBody(request.body, request.headers),
            redirect: options.redirect,
            signal: this.config.signal
              ? AbortSignal.any([controller.signal, this.config.signal])
              : controller.signal,
          });

          const body = await parseResponseBody(response, options.readBody);
          const normalizedHeaders = normalizeResponseHeaders(response.headers);
          historyEntry.response = {
            status: response.status,
            statusText: response.statusText,
            headers: normalizedHeaders,
            body,
          };
          historyEntry.duration = Date.now() - historyEntry.timestamp;
          if (
            (historyEntry.step === "request_authorization_server_metadata" ||
              historyEntry.step === "request_resource_metadata") &&
            response.url &&
            response.url !== request.url
          ) {
            metadataLandingUrls.set(request.url, response.url);
          }

          return {
            status: response.status,
            statusText: response.statusText,
            headers: normalizedHeaders,
            body,
            ok: response.ok,
          };
        } catch (error) {
          this.config.signal?.throwIfAborted();
          const duration = Date.now() - historyEntry.timestamp;
          historyEntry.duration = duration;
          historyEntry.error = {
            message:
              error instanceof Error && error.name === "AbortError"
                ? `Step timed out after ${this.config.stepTimeout}ms`
                : error instanceof Error
                  ? error.message
                  : String(error),
            details: error,
          };

          if (error instanceof Error && error.name === "AbortError") {
            throw new Error(
              `Step timed out after ${this.config.stepTimeout}ms`
            );
          }
          throw error;
        } finally {
          clearTimeout(timeoutHandle);
        }
      };

      // Pre-flight: a server that never challenges has no authorization
      // obligations to test, so the suite is not applicable rather than
      // failed. Runs for every version — 2025-03-26's machine goes straight
      // from `idle` to `discovery_start` and never probes on its own.
      const authRequirement = await probeAuthorizationRequirement(
        this.config,
        trackedRequest
      );

      if (authRequirement.requirement === "optional") {
        // Graded, not skipped. The flow's own unauthenticated probe sees the
        // same 2xx and continues into proactive discovery, which is exactly
        // the path a client signing in to this server takes.
        this.config.onProgress(
          `Anonymous access is allowed and OAuth is available — ${authRequirement.detail}. Grading discovery and the authorization flow.`
        );
      }

      if (authRequirement.requirement === "not-required") {
        notApplicableReason = authRequirement.detail;
        steps.push(
          buildAuthNotRequiredStep(
            this.config.protocolVersion,
            authRequirement.detail
          )
        );
      }

      const callbackUrl = redirectUrl;
      const machineForVersion = (protocolVersion: typeof wireVersion) =>
        createOAuthStateMachine({
          protocolVersion,
          registrationStrategy: this.config.registrationStrategy,
          state,
          getState,
          updateState,
          serverUrl: this.config.serverUrl,
          serverName: this.config.serverName,
          redirectUrl: callbackUrl,
          // The executor below is the caller's `fetchFn`, so the factory's
          // pre-flight guard is the only address check on this path: it has to
          // learn about the local allowance or a loopback server under test is
          // refused before its first well-known fetch.
          allowLoopbackMetadataFetch: isLoopbackOAuthUrl(this.config.serverUrl),
          allowPrivateMetadataFetch: this.config.allowPrivateNetwork,
          requestExecutor: (request) => trackedRequest(request),
          loadPreregisteredCredentials: async () => ({
            clientId: this.config.client.preregistered?.clientId,
            clientSecret: this.config.client.preregistered?.clientSecret,
          }),
          dynamicRegistration: mergeConformanceDynamicRegistration(
            this.config,
            callbackUrl
          ),
          clientIdMetadataUrl:
            this.config.client.clientIdMetadataUrl ??
            DEFAULT_MCPJAM_CLIENT_ID_METADATA_URL,
          customScopes: this.config.scopes,
          customHeaders: this.config.customHeaders,
          authMode: this.config.auth.mode,
          strictConformance: true,
          // Fail the discovery step on unusable OR RFC 9728-noncompliant PRM
          // resource metadata so downstream negative-test results aren't
          // produced against a broken baseline. A plain-http resource is the
          // one gap that does not stop the flow: `oauth_resource_urls_https`
          // grades it. Connect surfaces intentionally retain a looser
          // interoperability posture.
          resourceIndicatorEnforcement: "reject-rfc9728",
        });

      let machine = machineForVersion(wireVersion);
      let guard = 0;
      while (
        !notApplicableReason &&
        state.currentStep !== "complete" &&
        guard < 40
      ) {
        this.config.signal?.throwIfAborted();
        guard += 1;

        if (
          this.config.auth.mode === "client_credentials" &&
          state.currentStep === "received_client_credentials"
        ) {
          // The client_credentials grant has no user-agent leg, so PKCE and
          // the authorization round-trip do not exist for it to violate.
          for (const step of [
            "generate_pkce_parameters",
            "authorization_request",
            "received_authorization_code",
          ] as const) {
            steps.push(
              buildSkippedStepResult(
                step,
                "not-applicable",
                "The client_credentials grant has no authorization-code leg"
              )
            );
          }

          if (!state.authorizationServerMetadata?.token_endpoint) {
            steps.push(
              buildStepResult("token_request", "failed", 0, [], [], {
                message: "Missing token endpoint for client_credentials flow",
              })
            );
            break;
          }

          if (
            this.config.registrationStrategy === "dcr" &&
            (!state.clientId || !state.clientSecret)
          ) {
            steps.push(
              buildStepResult("token_request", "failed", 0, [], [], {
                message:
                  "Dynamic registration produced a public client and cannot be used for client_credentials",
              })
            );
            break;
          }

          const tokenClientId = state.clientId || this.config.auth.clientId;
          const tokenClientSecret =
            state.clientSecret || this.config.auth.clientSecret;

          const beforeLogs = state.infoLogs?.length ?? 0;
          const beforeHistory = state.httpHistory?.length ?? 0;
          activeCollector = { attempts: [] };
          const stepStartedAt = Date.now();

          try {
            const tokenResult: ClientCredentialsResult = await (
              this.deps.performClientCredentialsGrant ??
              performClientCredentialsGrant
            )({
              tokenEndpoint: state.authorizationServerMetadata.token_endpoint,
              clientId: tokenClientId,
              clientSecret: tokenClientSecret,
              tokenEndpointAuthMethod: state.tokenEndpointAuthMethod,
              scope: this.config.scopes,
              resource: resolveResourceIndicatorValue({
                serverUrl: this.config.serverUrl,
                prmResource: state.resourceMetadata?.resource,
                resolved: state.resourceIndicator,
              }),
              request: trackedRequest,
            });

            const durationMs = Date.now() - stepStartedAt;
            const logs = (state.infoLogs ?? []).slice(beforeLogs);
            const attempts = resolveAttempts(
              activeCollector,
              beforeHistory,
              state
            );
            steps.push(
              buildStepResult(
                "token_request",
                "passed",
                durationMs,
                logs,
                attempts
              )
            );

            updateState({
              currentStep: "received_access_token",
              accessToken: tokenResult.accessToken,
              refreshToken: tokenResult.refreshToken,
              tokenType: tokenResult.tokenType,
              expiresIn: tokenResult.expiresIn,
              lastResponse: {
                status: tokenResult.tokenResponse.status,
                statusText: tokenResult.tokenResponse.statusText,
                headers: tokenResult.tokenResponse.headers,
                body: tokenResult.tokenResponse.body,
              },
              error: undefined,
            });

            successfulTokenResponse = tokenResult.tokenResponse;
            steps.push(
              buildStepResult("received_access_token", "passed", 0, [], [])
            );
          } catch (error) {
            this.config.signal?.throwIfAborted();
            const durationMs = Date.now() - stepStartedAt;
            const logs = (state.infoLogs ?? []).slice(beforeLogs);
            const attempts = resolveAttempts(
              activeCollector,
              beforeHistory,
              state
            );
            const message =
              error instanceof Error ? error.message : String(error);
            steps.push(
              buildStepResult(
                "token_request",
                "failed",
                durationMs,
                logs,
                attempts,
                describeTokenClientRejection(
                  message,
                  state.authorizationServerMetadata?.token_endpoint,
                  Boolean(tokenClientSecret)
                ) ?? { message, details: error }
              )
            );
            break;
          } finally {
            activeCollector = undefined;
          }

          continue;
        }

        if (state.currentStep === "authorization_request") {
          if (!state.authorizationUrl) {
            steps.push(
              buildStepResult(
                "received_authorization_code",
                "failed",
                0,
                [],
                [],
                {
                  message: "Authorization URL was not generated",
                }
              )
            );
            break;
          }

          const beforeLogs = state.infoLogs?.length ?? 0;
          const beforeHistory = state.httpHistory?.length ?? 0;
          activeCollector = { attempts: [] };
          const stepStartedAt = Date.now();

          try {
            const recordCallbackCodeCount = (count: number) => {
              callbackCodeParameterCount = count;
            };
            const recordCallbackStateCount = (count: number) => {
              callbackStateParameterCount = count;
            };
            // The strategy calls this before it checks the callback, so S306
            // still sees an error callback that fails sign-in.
            const recordCallbackIss = (iss: string | undefined) => {
              authorizationResponse = iss ? { iss } : {};
            };
            const authorizationResult =
              this.config.auth.mode === "interactive"
                ? await interactiveSession!.authorize({
                    authorizationUrl: state.authorizationUrl,
                    expectedState: state.state,
                    recordCallbackCodeCount,
                    recordCallbackStateCount,
                    recordCallbackIss,
                    timeoutMs: this.config.stepTimeout,
                    openUrl: this.config.auth.openUrl,
                    signal: this.config.signal,
                  })
                : await (
                    this.deps.completeHeadlessAuthorization ??
                    completeHeadlessAuthorization
                  )({
                    authorizationUrl: state.authorizationUrl,
                    redirectUrl,
                    expectedState: state.state,
                    recordCallbackCodeCount,
                    recordCallbackStateCount,
                    recordCallbackIss,
                    request: trackedRequest,
                  });

            // A strategy passed in through deps may not call recordCallbackIss.
            authorizationResponse = authorizationResult.iss
              ? { iss: authorizationResult.iss }
              : {};

            // Auto can learn the required revision only after redemption. Check
            // the callback now so its issuer is verified before the code is sent.
            const checkIssuer =
              Boolean(this.deps.resolveAuthenticatedVersion) ||
              this.config.protocolVersion >= "2026-07-28";
            if (checkIssuer) {
              const issCheck = validateAuthorizationResponseIssuer({
                recordedIssuer:
                  state.recordedIssuer ??
                  state.authorizationServerMetadata?.issuer,
                returnedIss: authorizationResult.iss,
                issParameterSupported:
                  state.authorizationServerMetadata
                    ?.authorization_response_iss_parameter_supported,
              });
              if (!issCheck.ok) throw new Error(issCheck.reason);
            }

            updateState({
              currentStep: "received_authorization_code",
              authorizationCode: authorizationResult.code,
              authorizationResponseIss: authorizationResult.iss,
              error: undefined,
            });

            const durationMs = Date.now() - stepStartedAt;
            const logs = (state.infoLogs ?? []).slice(beforeLogs);
            const attempts = resolveAttempts(
              activeCollector,
              beforeHistory,
              state
            );
            const callback = buildStepResult(
              "received_authorization_code",
              "passed",
              durationMs,
              logs,
              attempts
            );
            if (checkIssuer) {
              callback.summary = authorizationResult.iss
                ? "The callback issuer matched the login issuer before the code was exchanged."
                : "The callback omitted the issuer and the server did not advertise issuer support.";
            }
            steps.push(callback);
          } catch (error) {
            this.config.signal?.throwIfAborted();
            updateState({
              currentStep: "received_authorization_code",
              error: error instanceof Error ? error.message : String(error),
            });
            const durationMs = Date.now() - stepStartedAt;
            const logs = (state.infoLogs ?? []).slice(beforeLogs);
            const attempts = resolveAttempts(
              activeCollector,
              beforeHistory,
              state
            );
            steps.push(
              buildStepResult(
                "received_authorization_code",
                "failed",
                durationMs,
                logs,
                attempts,
                {
                  message:
                    error instanceof Error ? error.message : String(error),
                  details: error,
                }
              )
            );
            break;
          } finally {
            activeCollector = undefined;
          }

          continue;
        }

        if (
          state.currentStep === "received_access_token" &&
          state.accessToken &&
          this.deps.resolveAuthenticatedVersion
        ) {
          try {
            const negotiated = await this.deps.resolveAuthenticatedVersion(
              state.accessToken
            );
            negotiatedVersion = negotiated;
            if (negotiated === undefined) {
              versionVerificationGap =
                "The server did not confirm an MCP version.";
            } else if (negotiated !== wireVersion) {
              machine = machineForVersion(negotiated);
              wireVersion = negotiated;
              gradeRecordedMetadata(steps, state, wireVersion);
            }
          } catch {
            this.config.signal?.throwIfAborted();
            const warning = negotiatedVersion
              ? `Could not apply the OAuth rules for ${negotiatedVersion}. Continuing verification with ${wireVersion}.`
              : `Could not negotiate the authenticated MCP version. Continuing verification with ${wireVersion}.`;
            versionVerificationGap = negotiatedVersion
              ? warning
              : "Auto could not verify the login against the server's MCP version.";
            const grant = steps.find(
              (step) => step.step === "received_access_token"
            );
            if (grant) grant.warnings = [...(grant.warnings ?? []), warning];
            this.config.onProgress(warning);
          }
        }
        const startStep = state.currentStep;
        const beforeLogs = state.infoLogs?.length ?? 0;
        this.config.signal?.throwIfAborted();
        const beforeHistory = state.httpHistory?.length ?? 0;
        activeCollector = { attempts: [] };
        const stepStartedAt = Date.now();

        await machine.proceedToNextStep();
        this.config.signal?.throwIfAborted();

        if (startStep === "token_request") {
          const tokenState = getState();
          if (
            tokenState.currentStep === "received_access_token" &&
            tokenState.accessToken
          ) {
            successfulTokenResponse = tokenState.lastResponse;
          }
        }

        const durationMs = Date.now() - stepStartedAt;
        const logs = (state.infoLogs ?? []).slice(beforeLogs);
        const attempts = resolveAttempts(activeCollector, beforeHistory, state);
        if (startStep === "request_authorization_server_metadata") {
          metadataAttempts = activeCollector.attempts;
        }
        activeCollector = undefined;

        if (
          this.config.oauthConformanceChecks &&
          startStep === "request_authorization_server_metadata"
        ) {
          endpointsHttps = gradeAuthorizationServerEndpoints(
            attempts,
            metadataLandingUrls,
            wireVersion === "2025-03-26" &&
              state.currentStep === "received_authorization_server_metadata"
              ? state.authorizationServerMetadata
              : undefined
          );
        }

        if (state.currentStep === startStep) {
          const message = state.error || `Step ${startStep} did not advance`;
          const failure = buildStepResult(
            startStep,
            "failed",
            durationMs,
            logs,
            attempts,
            (startStep === "token_request"
              ? describeTokenClientRejection(
                  message,
                  state.authorizationServerMetadata?.token_endpoint,
                  // Mirrors buildTokenRequestClientAuth: "none" drops the secret.
                  Boolean(state.clientSecret) &&
                    state.tokenEndpointAuthMethod !== "none"
                )
              : undefined) ?? { message }
          );

          // A successful iteration is named for the state it REACHED, so the
          // row directly above is the transition into `startStep` — same step,
          // no work of its own. A failure is named for the step that ran, so
          // appending here would print the same title twice: once green for
          // arriving, once red for the attempt. Fold them into the one row the
          // reader expects, keeping the transition's timing and evidence.
          const previous = steps[steps.length - 1];
          if (previous && previous.step === startStep) {
            steps[steps.length - 1] = {
              ...failure,
              durationMs: previous.durationMs + failure.durationMs,
              logs: [...previous.logs, ...failure.logs],
              httpAttempts: [...previous.httpAttempts, ...failure.httpAttempts],
              http: failure.http ?? previous.http,
            };
          } else {
            steps.push(failure);
          }
          break;
        }

        // The machines move to `received_401_unauthorized` for every probe
        // answer they continue past — a 401, a 403 carrying a Bearer
        // challenge, and a 200 — so arriving there says nothing about what the
        // server sent. Grade the probe's real status: only a 401 is the
        // challenge MCP requires. This catches what the pre-flight could not
        // (it was inconclusive, then the flow's own probe got through).
        if (
          startStep === "request_without_token" &&
          state.currentStep === "received_401_unauthorized" &&
          state.lastResponse
        ) {
          const probeStatus = state.lastResponse.status;
          const probe = classifyUnauthenticatedProbe({
            status: probeStatus,
            statusText: state.lastResponse.statusText,
            wwwAuthenticateHeader:
              state.lastResponse.headers?.["www-authenticate"],
          });

          // A server the pre-flight found publishing this server's metadata
          // is graded from proactive discovery, so its 2xx is expected here.
          // So is one the pre-flight saw challenge: a 401 proves it requires
          // sign-in, and a later 2xx cannot make that not applicable.
          if (
            probe.kind === "anonymous_allowed" &&
            authRequirement.requirement !== "optional" &&
            authRequirement.requirement !== "required"
          ) {
            notApplicableReason = `the server answered a request without a token with HTTP ${probeStatus}`;
            // Replace the transition into the probe with the same single row
            // the pre-flight reports, keeping the probe's evidence.
            const previous = steps[steps.length - 1];
            const transition =
              previous?.step === "request_without_token" ? previous : undefined;
            const row = buildAuthNotRequiredStep(
              this.config.protocolVersion,
              notApplicableReason,
              {
                durationMs: (transition?.durationMs ?? 0) + durationMs,
                logs: [...(transition?.logs ?? []), ...logs],
                httpAttempts: [
                  ...(transition?.httpAttempts ?? []),
                  ...attempts,
                ],
                http: attempts[attempts.length - 1] ?? transition?.http,
              }
            );
            if (transition) {
              steps[steps.length - 1] = row;
            } else {
              steps.push(row);
            }
            break;
          }

          if (probe.kind === "challenged" && !probe.specCompliant) {
            // Red, but the flow continues: the challenge still carries
            // everything discovery needs, so the remaining steps are graded.
            nonCompliantChallengeStatus = true;
            steps.push(
              buildStepResult(
                state.currentStep,
                "failed",
                durationMs,
                logs,
                attempts,
                {
                  message: `MCP server returned HTTP ${probeStatus} to a request without a token; MCP requires 401 Unauthorized`,
                }
              )
            );
            continue;
          }
        }

        steps.push(
          buildStepResult(
            state.currentStep,
            "passed",
            durationMs,
            logs,
            attempts
          )
        );
      }

      if (
        !notApplicableReason &&
        guard >= 40 &&
        state.currentStep !== "complete"
      ) {
        steps.push(
          buildStepResult(state.currentStep, "failed", 0, [], [], {
            message: "OAuth conformance runner exceeded its step guard",
          })
        );
      }

      // Verify while the sign-in token is fresh: the checks below refresh it,
      // and an authorization server may revoke old access tokens on refresh.
      const signInToken = state.accessToken;
      if (
        this.config.verification.listTools &&
        signInToken &&
        !versionVerificationGap &&
        deriveOAuthRunOutcome({
          steps,
          flowComplete: state.currentStep === "complete",
          notApplicableReason,
        }).outcome === "passed"
      ) {
        signInVerification = await this.verifySignIn(signInToken, wireVersion);
      }

      if (
        state.currentStep === "complete" &&
        // A non-401 challenge is red but leaves a complete flow to probe, so
        // it does not withhold the checks below.
        steps.every(
          (step) =>
            step.status !== "failed" ||
            (nonCompliantChallengeStatus &&
              step.step === "received_401_unauthorized")
        ) &&
        this.config.oauthConformanceChecks
      ) {
        const gradingConfig = { ...this.config, protocolVersion: wireVersion };
        const oauthCheckRedirectUrl = redirectUrl;
        if (this.config.registrationStrategy === "preregistered") {
          steps.push(
            buildSkippedStepResult(
              "oauth_dcr_http_redirect_uri",
              "not-applicable",
              "Dynamic client registration checks do not apply to pre-registered clients"
            )
          );
        } else {
          await recordOAuthCheck("oauth_dcr_http_redirect_uri", () =>
            runDcrHttpRedirectUriCheck({
              config: gradingConfig,
              state,
              trackedRequest,
              redirectUrl: oauthCheckRedirectUrl,
            })
          );
        }
        await recordOAuthCheck("oauth_invalid_client", () =>
          runInvalidClientCheck({
            config: gradingConfig,
            state,
            trackedRequest,
            redirectUrl: oauthCheckRedirectUrl,
          })
        );
        await recordOAuthCheck("oauth_invalid_authorize_redirect", () =>
          runInvalidAuthorizeRedirectCheck({
            config: gradingConfig,
            state,
            trackedRequest,
            redirectUrl: oauthCheckRedirectUrl,
          })
        );
        // Ask again with no token at the negotiated version. A public request
        // skips audit-106 only; the 401 check is still graded.
        await recordOAuthCheck(OAUTH_TOKEN_VALIDATION_CHECK_ID, () =>
          runInvalidTokenChecks(
            gradingConfig,
            trackedRequest,
            authRequirement.requirement === "optional" ||
              authRequirement.requirement === "inconclusive"
          )
        );
        if (oauthCheckRedirectUrl) {
          await recordOAuthCheck("oauth_invalid_redirect", () =>
            runInvalidRedirectCheck({
              config: gradingConfig,
              state,
              trackedRequest,
              redirectUrl: oauthCheckRedirectUrl,
            })
          );
        } else {
          // The check applies, but with no redirect URL there is nothing to
          // mismatch — untested, not inapplicable.
          steps.push(
            buildSkippedStepResult(
              "oauth_invalid_redirect",
              "could-not-run",
              "No redirect URL was available to mismatch against"
            )
          );
        }

        // Server-side spec obligations (HP-17 findings 3/4/5). These probe the
        // server independently of the client-capability matrix; a violation is
        // a hard failure against normative spec text.
        await recordOAuthCheck("oauth_unauthenticated_challenge", () =>
          runUnauthenticatedChallengeCheck({
            config: gradingConfig,
            state,
            trackedRequest,
          })
        );
        await recordOAuthCheck("oauth_resource_metadata_challenge", () =>
          runResourceMetadataChallengeCheck({
            config: gradingConfig,
            state,
            trackedRequest,
          })
        );
        await recordOAuthCheck("oauth_stale_session_rejection", () =>
          runStaleSessionRejectionCheck({
            config: gradingConfig,
            state,
            trackedRequest,
          })
        );

        const tokenRequestStep = [...steps]
          .reverse()
          .find((step) => step.step === "token_request");
        const tokenFormatOutcome = runTokenFormatCheck({
          tokenRequestStep,
          state,
        });
        steps.push(
          buildStepResult(
            tokenFormatOutcome.step,
            tokenFormatOutcome.status,
            tokenFormatOutcome.durationMs,
            [],
            [],
            tokenFormatOutcome.error
          )
        );

        // Refreshes the token. A server that rotates spends the run's old
        // refresh token, so the run keeps the new tokens for what follows.
        // With no new refresh token the old one stays, as OAuth 2.1 §4.3.2
        // has a client do.
        let refreshedTokens: RefreshedTokens | undefined;
        await recordOAuthCheck("oauth_refresh_token_rotation", async () => {
          const outcome = await runRefreshTokenRotationCheck({
            config: gradingConfig,
            state,
            trackedRequest,
          });
          refreshedTokens = outcome.refreshedTokens;
          return outcome;
        });
        if (refreshedTokens?.accessToken) {
          // The new access token's own type and lifetime replace sign-in's.
          updateState({
            accessToken: refreshedTokens.accessToken,
            tokenType: refreshedTokens.tokenType,
            expiresIn: refreshedTokens.expiresIn,
          });
        }
        if (refreshedTokens?.refreshToken) {
          updateState({ refreshToken: refreshedTokens.refreshToken });
        }

        // Refreshes for another server, then again for this one; the run
        // keeps this server's tokens.
        let audienceRefreshToken: string | undefined;
        let restoredTokens: RefreshedTokens | undefined;
        await recordOAuthCheck("oauth_token_audience_rejected", async () => {
          const outcome = await runTokenAudienceCheck({
            config: gradingConfig,
            state,
            trackedRequest,
          });
          audienceRefreshToken = outcome.rotatedRefreshToken;
          restoredTokens = outcome.restoredTokens;
          return outcome;
        });
        if (restoredTokens?.accessToken) {
          updateState({
            accessToken: restoredTokens.accessToken,
            tokenType: restoredTokens.tokenType,
            expiresIn: restoredTokens.expiresIn,
          });
        }
        if (audienceRefreshToken) {
          updateState({ refreshToken: audienceRefreshToken });
        }

        // Last of the checks: it refreshes the token, and a server that
        // rotates refresh tokens spends the run's old one on that refresh.
        let rotatedRefreshToken: string | undefined;
        await recordOAuthCheck("oauth_insufficient_scope_403", async () => {
          const outcome = await runInsufficientScopeCheck({
            config: gradingConfig,
            state,
            grantedScope: readGrantedScope(tokenRequestStep),
          });
          rotatedRefreshToken = outcome.rotatedRefreshToken;
          return outcome;
        });
        if (rotatedRefreshToken) {
          updateState({ refreshToken: rotatedRefreshToken });
        }
      }
    } finally {
      await interactiveSession?.stop().catch(() => undefined);
    }

    if (this.config.oauthConformanceChecks) {
      const checkId = "oauth_as_endpoints_https";
      if (notApplicableReason) {
        steps.push(
          buildSkippedStepResult(
            checkId,
            "not-applicable",
            "The MCP server does not use OAuth."
          )
        );
      } else {
        const grade = endpointsHttps ?? gradeAuthorizationServerEndpoints([]);
        steps.push({
          ...buildStepResult(checkId, grade.status, 0, [], [], grade.error),
          ...(grade.skipReason ? { skipReason: grade.skipReason } : {}),
        });
      }

      // Graded from the URLs alone, so an http server fails here even when
      // sign-in never finished. 2025-03-26 has no resource metadata.
      const resourceCheckId = "oauth_resource_urls_https";
      if (notApplicableReason) {
        steps.push(
          buildSkippedStepResult(
            resourceCheckId,
            "not-applicable",
            "The MCP server does not use OAuth."
          )
        );
      } else {
        const legacy = wireVersion === "2025-03-26";
        const resourceMetadataUrl = legacy
          ? undefined
          : state.resourceMetadataUrl;
        const grade = gradeResourceServerUrls({
          serverUrl: this.config.serverUrl,
          resourceMetadataUrl,
          resourceMetadataLandingUrl: resourceMetadataUrl
            ? metadataLandingUrls.get(resourceMetadataUrl)
            : undefined,
          resource: legacy ? undefined : advertisedResource(state),
        });
        steps.push(
          buildStepResult(resourceCheckId, grade.status, 0, [], [], grade.error)
        );
      }

      // S091 and S092 read the same callback, so they share why it is missing.
      const callbackNotApplicable = notApplicableReason
        ? "The server did not require sign-in, so there was no authorization callback."
        : this.config.auth.mode === "client_credentials"
          ? "Client credentials do not use an authorization callback."
          : undefined;
      // Only a failure that stopped sign-in: a check that failed after the
      // callback is not why the count is missing.
      const earlierStepFailed =
        steps.some((step) => step.status === "failed") &&
        !steps.some(
          (step) =>
            step.step === "received_authorization_code" &&
            step.status === "passed"
        );
      const callbackGrades = [
        {
          step: AUTHORIZATION_RESPONSE_SINGLE_CODE,
          grade: gradeAuthorizationResponseCode({
            notApplicableMessage: callbackNotApplicable,
            codeParameterCount: callbackCodeParameterCount,
            earlierStepFailed,
          }),
        },
        {
          step: AUTHORIZATION_RESPONSE_SINGLE_STATE,
          grade: gradeAuthorizationResponseState({
            notApplicableMessage: callbackNotApplicable,
            stateParameterCount: callbackStateParameterCount,
            earlierStepFailed,
          }),
        },
      ] as const;
      for (const { step, grade } of callbackGrades) {
        steps.push({
          ...buildStepResult(step, grade.status, 0, [], [], grade.error),
          ...(grade.skipReason ? { skipReason: grade.skipReason } : {}),
        });
      }
      const tokenGrade = gradeTokenResponseNoStore({
        applicable: !notApplicableReason,
        tokenResponse: successfulTokenResponse,
      });
      steps.push({
        ...buildStepResult(
          TOKEN_RESPONSE_NO_STORE,
          tokenGrade.status,
          0,
          [],
          [],
          tokenGrade.error
        ),
        ...(tokenGrade.skipReason ? { skipReason: tokenGrade.skipReason } : {}),
      });
    }

    if (this.config.oauthConformanceChecks) {
      await recordOAuthCheck(ISS_ADVERTISED_WHEN_SENT, async () => ({
        step: ISS_ADVERTISED_WHEN_SENT,
        durationMs: 0,
        ...gradeIssAdvertisedWhenSent({
          protocolVersion: wireVersion,
          noOAuth: notApplicableReason !== undefined,
          clientCredentials: this.config.auth.mode === "client_credentials",
          authorizationResponse,
          metadata: state.authorizationServerMetadata,
        }),
      }));
    }

    if (
      this.config.oauthConformanceChecks &&
      !steps.some((step) => step.step === OAUTH_TOKEN_VALIDATION_CHECK_ID)
    ) {
      steps.push(
        buildSkippedStepResult(
          OAUTH_TOKEN_VALIDATION_CHECK_ID,
          notApplicableReason ? "not-applicable" : "could-not-run",
          notApplicableReason
            ? "The server does not require an access token for this request."
            : "Sign-in did not complete, so token validation could not be checked."
        )
      );
    }

    // The checks above run only when every step of the flow passed. The
    // rotation check needs no input, so it always gets a row: it could not
    // run, or does not apply (2025-03-26, where rotation is only a SHOULD, or
    // a client_credentials client, which has a secret).
    if (
      this.config.oauthConformanceChecks &&
      !notApplicableReason &&
      !steps.some((step) => step.step === "oauth_refresh_token_rotation")
    ) {
      steps.push(
        wireVersion === "2025-03-26"
          ? buildSkippedStepResult(
              "oauth_refresh_token_rotation",
              "not-applicable",
              REFRESH_ROTATION_NOT_REQUIRED_2025_03_26
            )
          : this.config.auth.mode === "client_credentials"
            ? buildSkippedStepResult(
                "oauth_refresh_token_rotation",
                "not-applicable",
                REFRESH_ROTATION_CONFIDENTIAL_CLIENT
              )
            : buildSkippedStepResult(
                "oauth_refresh_token_rotation",
                "could-not-run",
                "An earlier step failed, so this check did not run. Fix that step and run again."
              )
      );
    }

    if (
      this.config.oauthConformanceChecks &&
      !notApplicableReason &&
      !steps.some((step) => step.step === "oauth_token_audience_rejected")
    ) {
      steps.push(
        wireVersion === "2025-03-26"
          ? buildSkippedStepResult(
              "oauth_token_audience_rejected",
              "not-applicable",
              TOKEN_AUDIENCE_NOT_REQUIRED_2025_03_26
            )
          : buildSkippedStepResult(
              "oauth_token_audience_rejected",
              "could-not-run",
              "An earlier step failed, so this check did not run. Fix that step and run again."
            )
      );
    }

    // The checks above run only when every step of the flow passed. When the
    // user asked for this one (a tool and a scope are set) and a step failed,
    // report that it could not run instead of leaving no row at all.
    const scopeProbe = this.config.insufficientScopeProbe;
    if (
      this.config.oauthConformanceChecks &&
      !notApplicableReason &&
      scopeProbe?.toolName &&
      scopeProbe.scope &&
      !steps.some((step) => step.step === "oauth_insufficient_scope_403")
    ) {
      steps.push(
        buildSkippedStepResult(
          "oauth_insufficient_scope_403",
          "could-not-run",
          "An earlier step failed, so this check did not run. Fix that step and run again."
        )
      );
    }

    if (this.config.oauthConformanceChecks) {
      gradeAuthorizationServerMetadataStatus(
        steps,
        wireVersion,
        state.authorizationServerUrl,
        notApplicableReason !== undefined,
        metadataAttempts
      );
      // Each grader puts its row right after discovery, so the last call is
      // the first row.
      gradeAuthorizationServerMetadataIssuerMatch(
        steps,
        wireVersion,
        state.authorizationServerUrl,
        notApplicableReason !== undefined,
        metadataAttempts
      );
      gradeAuthorizationServerMetadataJsonObject(
        steps,
        wireVersion,
        state.authorizationServerUrl,
        notApplicableReason !== undefined,
        metadataAttempts
      );
      gradeAuthorizationServerMetadataContentType(
        steps,
        wireVersion,
        state.authorizationServerUrl,
        notApplicableReason !== undefined,
        metadataAttempts
      );
    }

    if (versionVerificationGap) {
      const verificationStep = steps.find(
        (step) => step.step === "authenticated_mcp_request"
      );
      if (verificationStep?.status === "passed") {
        verificationStep.status = "skipped";
        verificationStep.skipReason = "could-not-run";
        verificationStep.error = { message: versionVerificationGap };
      }
    }
    const gradingConfig = { ...this.config, protocolVersion: wireVersion };
    const derived = deriveOAuthRunOutcome({
      steps,
      flowComplete: state.currentStep === "complete",
      notApplicableReason,
    });
    let outcome: OAuthRunOutcome = derived.outcome;
    let incompleteReason = derived.incompleteReason;
    let passed = outcome === "passed";

    // ── Post-auth verification ────────────────────────────────────────
    // It ran right after sign-in. The profile check's refresh runs here, so
    // the checks above start from the sign-in grant whatever it does. Its
    // steps join the report after the checks' verdict, so they never change
    // how a check is graded.
    const verification = signInVerification?.verification;
    const profileId = signInVerification?.profileId;
    if (signInVerification) {
      steps.push(...signInVerification.steps);
      let verificationFailed = signInVerification.failed;
      const afterRefresh = profileId
        ? await this.verifyProfileAfterRefresh(state, profileId, wireVersion)
        : undefined;
      if (afterRefresh) {
        steps.push(afterRefresh.step);
        verificationFailed ||= afterRefresh.failed;
        if (afterRefresh.tokens) updateState(afterRefresh.tokens);
      }
      if (verificationFailed) {
        passed = false;
        outcome = "failed";
        incompleteReason = undefined;
      }
    }

    let summary = buildSummary(gradingConfig, steps, outcome);
    if (
      negotiatedVersion &&
      negotiatedVersion !== this.config.protocolVersion
    ) {
      summary += ` Login began with ${this.config.protocolVersion}. The authenticated server negotiated ${negotiatedVersion}.`;
    } else if (this.deps.resolveAuthenticatedVersion && !negotiatedVersion) {
      summary += " The server's MCP version was not confirmed.";
    }
    const durationMs = Date.now() - startedAt;

    return {
      passed,
      outcome,
      ...(incompleteReason ? { incompleteReason } : {}),
      protocolVersion: gradingConfig.protocolVersion,
      registrationStrategy: this.config.registrationStrategy,
      serverUrl: this.config.serverUrl,
      steps,
      summary,
      durationMs,
      credentials: buildCredentials(state),
      verification,
      ...(profileId ? { profileId } : {}),
      ...oauthReadiness(gradingConfig, state),
    };
  }

  /**
   * Post-auth verification: connects with the sign-in token, lists tools,
   * captures the OpenAI profile twice when the server has a profile tool, and
   * calls the configured tool. Nothing here refreshes the token. The run calls
   * it right after sign-in and adds what it returns to the report after the
   * verdict.
   */
  private async verifySignIn(
    accessToken: string,
    wireVersion: NormalizedOAuthConformanceConfig["protocolVersion"]
  ): Promise<SignInVerification> {
    const verification: VerificationResult = {};
    const steps: StepResult[] = [];
    let failed = false;
    let profileId: string | undefined;
    try {
      await withEphemeralClient(
        this.verificationConfig(accessToken, wireVersion),
        async (manager, serverId) => {
          // List tools
          const listStart = Date.now();
          try {
            const toolsResult = await listTools(manager, { serverId });
            const listDuration = Date.now() - listStart;
            verification.listTools = {
              passed: true,
              toolCount: toolsResult.tools.length,
              durationMs: listDuration,
            };
            steps.push(
              buildStepResult(
                "verify_list_tools",
                "passed",
                listDuration,
                [],
                []
              )
            );
            if (
              this.config.verification.profile?.enabled !== false &&
              findOpenAIProfileTool(toolsResult.tools)
            ) {
              const start = Date.now();
              const first = await captureOpenAIProfile(manager, serverId, {
                timeoutMs: this.config.verification.timeout,
              });
              const shapeOk = !!first.profile && first.structuredContent;
              steps.push({
                ...buildStepResult(
                  "verify_profile_shape",
                  shapeOk ? "passed" : "failed",
                  Date.now() - start,
                  [],
                  [],
                  shapeOk
                    ? undefined
                    : {
                        message: "Return a valid profile in structuredContent.",
                      }
                ),
                intrusiveness: "active",
              });
              if (!shapeOk) {
                failed = true;
              }
              if (first.profile) {
                profileId = first.profile.id;
                const second = await captureOpenAIProfile(manager, serverId, {
                  timeoutMs: this.config.verification.timeout,
                });
                const stable = second.profile?.id === first.profile.id;
                steps.push({
                  ...buildStepResult(
                    "verify_profile_stable",
                    stable ? "passed" : "failed",
                    Date.now() - start,
                    [],
                    [],
                    stable
                      ? undefined
                      : {
                          message:
                            "The same credentials did not return the same profile identity.",
                        }
                  ),
                  intrusiveness: "active",
                });
                if (!stable) {
                  failed = true;
                }
                const resemblesDisplay =
                  first.profile.id === first.profile.email ||
                  first.profile.id === first.profile.name ||
                  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(first.profile.id);
                steps.push({
                  ...buildStepResult(
                    "verify_profile_id_opaque",
                    "passed",
                    0,
                    [],
                    []
                  ),
                  ...(resemblesDisplay
                    ? {
                        warnings: [
                          "The ID resembles display metadata; verify immutability and non-reassignment. This is a heuristic.",
                        ],
                      }
                    : {}),
                  intrusiveness: "passive",
                });
              }
            }
          } catch (error) {
            const listDuration = Date.now() - listStart;
            const message =
              error instanceof Error ? error.message : String(error);
            verification.listTools = {
              passed: false,
              durationMs: listDuration,
              error: message,
            };
            steps.push(
              buildStepResult(
                "verify_list_tools",
                "failed",
                listDuration,
                [],
                [],
                {
                  message,
                }
              )
            );
            failed = true;
            return;
          }

          // Call tool (optional)
          const callToolConfig = this.config.verification.callTool;
          if (callToolConfig) {
            const callStart = Date.now();
            try {
              await manager.executeTool(
                serverId,
                callToolConfig.name,
                callToolConfig.params ?? {}
              );
              const callDuration = Date.now() - callStart;
              verification.callTool = {
                passed: true,
                toolName: callToolConfig.name,
                durationMs: callDuration,
              };
              steps.push(
                buildStepResult(
                  "verify_call_tool",
                  "passed",
                  callDuration,
                  [],
                  []
                )
              );
            } catch (error) {
              const callDuration = Date.now() - callStart;
              const message =
                error instanceof Error ? error.message : String(error);
              verification.callTool = {
                passed: false,
                toolName: callToolConfig.name,
                durationMs: callDuration,
                error: message,
              };
              steps.push(
                buildStepResult(
                  "verify_call_tool",
                  "failed",
                  callDuration,
                  [],
                  [],
                  {
                    message,
                  }
                )
              );
              failed = true;
            }
          }
        },
        {
          signal: this.config.signal,
          serverId: "__conformance_verify__",
          timeout: this.config.verification.timeout ?? 30_000,
        }
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      verification.listTools = {
        passed: false,
        durationMs: 0,
        error: message,
      };
      steps.push(
        buildStepResult("verify_list_tools", "failed", 0, [], [], { message })
      );
      failed = true;
    }
    return { verification, steps, failed, profileId };
  }

  /** The MCP connection post-auth verification makes with `accessToken`. */
  private verificationConfig(
    accessToken: string,
    wireVersion: NormalizedOAuthConformanceConfig["protocolVersion"]
  ): HttpServerConfig {
    return {
      url: this.config.serverUrl,
      accessToken,
      requestInit: this.config.customHeaders
        ? { headers: this.config.customHeaders }
        : undefined,
      timeout: this.config.verification.timeout ?? 30_000,
      // Post-auth verification must speak the negotiated wire era. For 2026
      // the MCP endpoint is stateless (no initialize), so pin the transport;
      // older OAuth flows keep the legacy default (unset).
      ...(wireVersion === "2026-07-28"
        ? { mcpProtocolVersion: "2026-07-28" as const }
        : {}),
    };
  }

  /**
   * The profile check's last step: refresh the run's grant and check that the
   * new token returns the same profile. The run calls it after the checks,
   * with its final tokens, so their refreshes start from the sign-in grant
   * whatever this one does. Returns the refreshed tokens for the run to keep,
   * or nothing when the run has no grant to refresh.
   */
  private async verifyProfileAfterRefresh(
    state: OAuthFlowState,
    profileId: string,
    wireVersion: NormalizedOAuthConformanceConfig["protocolVersion"]
  ): Promise<ProfileRefreshVerification | undefined> {
    if (
      !state.refreshToken ||
      !state.authorizationServerUrl ||
      !state.clientId
    ) {
      return undefined;
    }
    const refreshStarted = Date.now();
    let tokens: ProfileRefreshVerification["tokens"];
    try {
      const refreshed = await refreshAuthorization(
        state.authorizationServerUrl,
        {
          metadata: state.authorizationServerMetadata,
          clientInformation: {
            client_id: state.clientId,
            ...(state.clientSecret
              ? { client_secret: state.clientSecret }
              : {}),
            ...(state.tokenEndpointAuthMethod
              ? { token_endpoint_auth_method: state.tokenEndpointAuthMethod }
              : {}),
          },
          refreshToken: state.refreshToken,
          resource: resolveResourceIndicatorValue({
            serverUrl: this.config.serverUrl,
            prmResource: state.resourceMetadata?.resource,
            resolved: state.resourceIndicator,
          }),
          // An authorization server that requires one of the
          // run's custom headers gets it on discovery and on
          // the token exchange; without it here the refresh
          // fails and a healthy server is reported as failing
          // profile stability. Authorization is excluded —
          // `refreshAuthorization` owns that one.
          fetchFn: (input, init) => {
            const headers = new Headers(init?.headers);
            for (const [name, value] of Object.entries(
              this.config.customHeaders ?? {}
            ))
              if (name.toLowerCase() !== "authorization" && !headers.has(name))
                headers.set(name, value);
            return (this.config.fetchFn ?? fetch)(input, {
              ...init,
              headers,
              signal: AbortSignal.timeout(
                this.config.verification.timeout ?? 30_000
              ),
            });
          },
        }
      );
      tokens = {
        accessToken: refreshed.access_token,
        refreshToken: refreshed.refresh_token ?? state.refreshToken,
      };
      const refreshedProfile = await withEphemeralClient(
        this.verificationConfig(refreshed.access_token, wireVersion),
        (manager, serverId) =>
          captureOpenAIProfile(manager, serverId, {
            timeoutMs: this.config.verification.timeout,
          }),
        {
          signal: this.config.signal,
          serverId: "__conformance_verify__",
          timeout: this.config.verification.timeout ?? 30_000,
        }
      );
      const same = refreshedProfile.profile?.id === profileId;
      return {
        step: {
          ...buildStepResult(
            "verify_profile_stable_after_refresh",
            same ? "passed" : "failed",
            Date.now() - refreshStarted,
            [],
            [],
            same
              ? undefined
              : {
                  message:
                    "Profile identity changed or became unavailable after refresh.",
                }
          ),
          intrusiveness: "active",
        },
        failed: !same,
        tokens,
      };
    } catch {
      return {
        step: {
          ...buildStepResult(
            "verify_profile_stable_after_refresh",
            "failed",
            Date.now() - refreshStarted,
            [],
            [],
            { message: "Could not refresh and verify the profile identity." }
          ),
          intrusiveness: "active",
        },
        failed: true,
        tokens,
      };
    }
  }
}

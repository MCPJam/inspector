import { DiscoveryResultError } from "../discovery-result.js";
import {
  buildOutcomeSummary,
  decideConformanceOutcome,
  isUnrunCheck,
} from "../conformance-outcome.js";
import {
  AUTHORIZATION_REQUIRED_MESSAGE,
  isAuthorizationRefusal,
  isUnauthorizedProbe,
} from "../conformance-authorization.js";
import { isMissingInputCheck } from "../conformance-input.js";
import {
  loginRequiredDetails,
  type ConformanceCredentialSource,
} from "../conformance-login.js";
import { PROTOCOL_CHECK_CATALOG } from "../conformance-catalog.js";
import { captureConformanceRun } from "../telemetry.js";
import {
  buildConformanceProfileStamp,
  conformanceProfile,
  partitionByProfile,
} from "../conformance-profile.js";
import type { HttpServerConfig } from "../mcp-client-manager/index.js";
import { isKnownProtocolVersion } from "../mcp-client-manager/mcp-protocol-version.js";
import {
  type ListToolsParams,
  listPrompts,
  listResources,
  listTools,
  withEphemeralClient,
} from "../operations.js";
import {
  CORE_CHECKS,
  httpRpcErrorCode,
  rpcErrorCode,
  withRecordedMetadata,
} from "./checks/core.js";
import { RESOURCE_CHECKS } from "./checks/resources.js";
import {
  MODERN_CHECK_METADATA,
  MODERN_WIRE_VERSION,
  probeServerDiscover,
  runModernChecks,
  subscriptionCloseAdvice,
} from "./checks/modern.js";
import {
  PROTOCOL_CHECK_METADATA,
  runProtocolChecks,
} from "./checks/protocol.js";
import { runSecurityChecks } from "./checks/security.js";
import { runTransportChecks } from "./checks/transport.js";
import { withRecordedUtf8 } from "./checks/messages-utf8.js";
import { runWireSchemaCheck, WIRE_SCHEMA_CHECK_ID } from "./checks/wire.js";
import { withRecordedResultTypes } from "./checks/result-type.js";
import { withRecordedInputRequiredMethods } from "./checks/input-required-methods.js";
import { withRecordedServerRequestsOnStream } from "./checks/server-requests-on-stream.js";
import { TOOL_CHECKS } from "./checks/tools.js";
import { PROMPT_CHECKS } from "./checks/prompts.js";
import {
  blockedResult,
  errorMessage,
  failedResult,
  couldNotRunResult,
} from "./checks/helpers.js";
import { awaitWithSignal } from "../abort-signal.js";
import { eraGate, runSelectedClientChecks } from "./client-check-runner.js";
import type {
  MCPCheckCategory,
  MCPCheckId,
  MCPCheckResult,
  MCPClientCheckContext,
  MCPClientCheckDefinition,
  MCPConformanceConfig,
  MCPConformanceResult,
  MCPReadinessOutcome,
  MCPServerSurfaceSnapshot,
  SurfaceListing,
  NormalizedMCPConformanceConfig,
  RawHttpCheckContext,
} from "./types.js";
import { MCP_CHECK_CATEGORIES } from "./types.js";
import {
  modernPinRefusal,
  pinRefusalChecks,
  pinRefusalResults,
} from "./version-refusal.js";
import {
  adviceSelected,
  collectClientAdvice,
  collectRawAdvice,
  splitReadinessOutcomes,
} from "./readiness.js";
import { WireObservationRecorder } from "./wire-observations.js";
import type { RawHttpResult } from "./raw-http.js";
import {
  probeSessionId,
  SESSION_ID_ADVICE,
  sessionIdOutcome,
} from "./session-id-advice.js";
import { createCapturingFetch } from "./raw-capture.js";
import {
  NEW_MCP_CHECK_IDS,
  withoutHiddenCheckIds,
} from "../conformance-new-checks.js";
import {
  createNegotiationProbeHold,
  pinnedDiscoveryFailure,
  type NegotiationProbeHold,
} from "./negotiation-probes.js";
import {
  eraForProtocolVersion,
  normalizeMCPConformanceConfig,
} from "./validation.js";

const CLIENT_CHECKS = [
  ...CORE_CHECKS,
  ...TOOL_CHECKS,
  ...PROMPT_CHECKS,
  ...RESOURCE_CHECKS,
] as const;

const RAW_CHECK_CATEGORY_ENTRIES: ReadonlyArray<
  readonly [MCPCheckId, MCPCheckCategory]
> = [
  ...Object.values(PROTOCOL_CHECK_METADATA).map(
    (check): readonly [MCPCheckId, MCPCheckCategory] => [
      check.id,
      check.category,
    ]
  ),
  ["localhost-host-rebinding-rejected", "security"],
  ["server-sse-polling-session", "transport"],
  ["server-sse-streams-functional", "transport"],
  ["notification-post-accepted", "transport"],
  ["get-stream-or-405", "transport"],
  ["session-id-visible-ascii", "transport"],
  ["post-response-content-type", "transport"],
  [WIRE_SCHEMA_CHECK_ID, "protocol"],
  ...Object.values(MODERN_CHECK_METADATA).map(
    (check): readonly [MCPCheckId, MCPCheckCategory] => [
      check.id,
      check.category,
    ]
  ),
];

const CHECK_CATEGORY_BY_ID = new Map<MCPCheckId, MCPCheckCategory>([
  ...CLIENT_CHECKS.map((check): readonly [MCPCheckId, MCPCheckCategory] => [
    check.id,
    check.category,
  ]),
  ...RAW_CHECK_CATEGORY_ENTRIES,
]);

function buildCheckSelection(
  config: NormalizedMCPConformanceConfig
): Set<MCPCheckId> {
  // A retired advice id runs its check whatever was picked, as the advice did.
  const retiredAdvice = config.retiredAdviceCheckIds ?? [];
  if (config.checkIds !== undefined) {
    return new Set([...config.checkIds, ...retiredAdvice]);
  }

  return new Set([
    // A default run leaves out the checks behind the flag while it is off.
    ...withoutHiddenCheckIds(
      [...CHECK_CATEGORY_BY_ID.entries()]
        .filter(([, category]) => config.categories.includes(category))
        .map(([checkId]) => checkId),
      NEW_MCP_CHECK_IDS,
      config.newChecks,
    ),
    ...retiredAdvice,
  ]);
}

function summarizeChecks(checks: MCPCheckResult[]) {
  return Object.fromEntries(
    MCP_CHECK_CATEGORIES.map((category) => {
      const categoryChecks = checks.filter(
        (check) => check.category === category
      );
      return [
        category,
        {
          total: categoryChecks.length,
          passed: categoryChecks.filter((check) => check.status === "passed")
            .length,
          failed: categoryChecks.filter((check) => check.status === "failed")
            .length,
          skipped: categoryChecks.filter((check) => check.status === "skipped")
            .length,
          couldNotRun: categoryChecks.filter(isUnrunCheck).length,
        },
      ];
    })
  ) as MCPConformanceResult["categorySummary"];
}

const buildSummary = buildOutcomeSummary;

function createServerConfig(
  config: NormalizedMCPConformanceConfig,
  recorder: WireObservationRecorder,
  negotiationProbes: NegotiationProbeHold
): HttpServerConfig {
  // The client's traffic is only visible UNNORMALIZED here: by the time a
  // result reaches app code the official Client has consumed the wire-only
  // members (`resultType`, the cache hints, the `_meta` envelope) that the
  // schema check exists to inspect. Wrapping its base fetch is the one seam
  // that sees them.
  //
  // No double-counting with the raw path: `rawRequest` builds its own
  // capturing fetch over `config.fetchFn` and records there, while this
  // wrapper sits on the Client's `baseFetch`. The two stacks never share an
  // exchange.
  const recordingFetch: typeof fetch = async (input, init) => {
    init?.signal?.throwIfAborted();
    // ONE CAPTURE PER CALL. A single shared instance appends every exchange to
    // one array, and reading the last element after an `await` is only correct
    // while nothing else is in flight — which is never true here: the client
    // phase fans `tools/list`, `prompts/list`, `resources/list` and
    // `resources/templates/list` out through one `Promise.all`. Whichever
    // settles second would be recorded twice and the other not at all, and
    // since `recordExchange` derives the request method from the exchange it
    // was handed, a `tools/list` response would be graded against
    // `ListPromptsResult` — a fabricated violation in the one check whose
    // entire value is correlation.
    // NEVER BUFFER A STREAM THE SERVER MAY HOLD OPEN. The capturing fetch
    // reads the response body to completion before returning it — its own
    // docstring says it is "NOT suitable for wrapping a long-lived stream" —
    // and the official client opens a standing `GET` with
    // `accept: text/event-stream` through exactly this seam
    // (`_startOrAuthSse`). A conforming 2025-era server that holds that stream
    // open would never let the capture resolve, so the transport would never
    // receive its response and the run would hang against a server that did
    // nothing wrong. The same applies to a POST answered over SSE that the
    // server keeps open (closing it is only a SHOULD).
    //
    // `skipStreamBodies` records those head-only — status and headers, no body
    // — and hands the stream to the transport. `onStreamFrame` records each
    // frame as the transport reads it, so S233 sees a request on an SSE answer
    // without waiting for the stream to close.
    const capture = createCapturingFetch(config.fetchFn, {
      skipStreamBodies: true,
      onStreamFrame: (exchange, frame) =>
        recorder.recordSseFrame(exchange, frame),
    });
    const response = await capture.fetch(input, init);
    for (const exchange of capture.exchanges) {
      if (negotiationProbes.hold(exchange)) continue;
      recorder.recordExchange(exchange);
    }
    return response;
  };
  return {
    url: config.serverUrl,
    accessToken: config.accessToken,
    requestInit: config.customHeaders
      ? { headers: config.customHeaders }
      : undefined,
    timeout: config.checkTimeout,
    // Flows through the negotiation resolver: a modern (stateless) pin makes
    // the underlying Client negotiate the 2026 era so a modern-only server can
    // connect at all. Absent ⇒ `auto` (automatic negotiation is always on), so
    // an unconfigured conformance run detects the era the server negotiates.
    mcpProtocolVersion: config.protocolVersion,
    // THE SAME GUARD THE RAW PROBES GET. `fetchFn` used to reach only the raw
    // HTTP/SSE probes, so the one real MCP connection this suite opens dialled
    // through the global fetch and followed its redirects unchecked — a
    // hosted-mode SSRF hole this file's own comment used to document. Threading
    // it in as the transport's base fetch closes it: one guard, one target, no
    // second resolution.
    baseFetch: recordingFetch,
  };
}

const METHOD_NOT_FOUND = -32601;

async function safeListResourceTemplates(
  ctx: Pick<MCPClientCheckContext, "manager" | "serverId">,
  signal?: AbortSignal,
  onFailed?: (error: unknown) => void
): Promise<string[]> {
  try {
    // Conformance is a raw-evidence surface: bypass the SEP-2549 response
    // cache so the check always exercises the live wire.
    const result = await ctx.manager.listResourceTemplates(
      ctx.serverId,
      undefined,
      { cacheMode: "bypass", signal }
    );
    return (result.resourceTemplates ?? []).map(
      (template) => template.uriTemplate
    );
  } catch (error) {
    // No revision requires `resources/templates/list`, so "method not found"
    // means the server has no templates, as in `walkResourceTemplates`. It is
    // an empty listing, not a failed one. Only the code decides: 2026-07-28
    // sends it with HTTP 404, and words like "unsupported" also fit an
    // unrelated HTTP failure.
    if ((rpcErrorCode(error) ?? httpRpcErrorCode(error)) !== METHOD_NOT_FOUND) {
      onFailed?.(error);
    }
    return [];
  }
}

async function runClientChecks(
  config: NormalizedMCPConformanceConfig,
  selectedCheckIds: Set<MCPCheckId>,
  recorder: WireObservationRecorder
): Promise<{
  checks: MCPCheckResult[];
  config: NormalizedMCPConformanceConfig;
  surface?: MCPServerSurfaceSnapshot;
  readiness: MCPReadinessOutcome[];
  /**
   * An Auto run's connection was refused for credentials before the era was
   * negotiated. `checks` then already holds every selected check, client and
   * raw, as could-not-run, and the raw families must not run against a
   * guessed era.
   */
  authorizationRefused?: true;
  /** The pinned version was refused: no raw check or advice may run. */
  versionRefused?: true;
  /** The `server/discover` answer already in hand, for the modern track. */
  discover?: RawHttpResult;
  /** The check that carries a failed connect, for checks blocked by it. */
  connectFailedCheck?: { id: MCPCheckId; title: string };
}> {
  const selectedClientChecks = CLIENT_CHECKS.filter((check) =>
    selectedCheckIds.has(check.id)
  );

  // Explicit pins already carry their era into the raw runners. Auto mode
  // still needs one real MCP connection so raw-only protocol/security/
  // transport selections use the version the server actually negotiated.
  if (
    selectedClientChecks.length === 0 &&
    config.protocolVersion !== undefined
  ) {
    // With no client connect, a 2026 pin has nothing that would see the
    // server refuse it: ask once, so a refusal stops the run as it does on
    // the client path instead of failing every raw probe. (A 2025 pin sees it
    // in each probe's own `initialize`; see `legacy-handshake.ts`.)
    // The modern track grades this same answer, so the run still asks once.
    if (config.era === "modern" && selectedCheckIds.size > 0) {
      let discover: RawHttpResult | undefined;
      try {
        discover = await probeServerDiscover({
          config,
          serverUrl: config.serverUrl,
          fetchFn: config.fetchFn,
          recorder,
        });
      } catch {
        // Unreachable: Server Discover sends its own and grades that.
        config.signal?.throwIfAborted();
      }
      const refusal =
        discover !== undefined ? modernPinRefusal(discover) : undefined;
      if (discover !== undefined && !refusal) {
        return { checks: [], config, readiness: [], discover };
      }
      if (refusal) {
        return {
          checks: pinRefusalResults(
            {
              pinned: config.protocolVersion,
              offered: refusal.offered,
              extraDetails: {
                status: refusal.status,
                error: {
                  code: refusal.error.code,
                  message: refusal.error.message,
                },
              },
            },
            {
              config,
              selectedCheckIds,
              selectedClientChecks,
              categoryOf: (id) => CHECK_CATEGORY_BY_ID.get(id) ?? "protocol",
            }
          ),
          config,
          readiness: [],
          versionRefused: true,
        };
      }
    }
    return { checks: [], config, readiness: [] };
  }

  const negotiationProbes = createNegotiationProbeHold(
    recorder,
    config.protocolVersion === undefined
  );
  // The connect is the initialize handshake, so `server-initialize` reports
  // its duration rather than the near-zero time to read the stored result.
  const connectStartedAt = Date.now();
  try {
    return await withEphemeralClient(
      createServerConfig(config, recorder, negotiationProbes),
      async (manager, serverId) => {
        config.signal?.throwIfAborted();
        const connectDurationMs = Date.now() - connectStartedAt;
        // `getManagedClient()` works for every era — the modern pin and the
        // legacy path both resolve to a `ManagedMcpClient` (the stateless
        // preview adapter was removed in Phase 1C; both go through the
        // official Client now). Absent only if connect failed to register a
        // client, which is a genuine error.
        const client = manager.getManagedClient(serverId);
        if (!client) {
          throw new Error("Managed MCP client is unavailable after connect");
        }

        const initializationInfo = manager.getInitializationInfo(serverId);
        const negotiatedProtocolVersion = initializationInfo?.protocolVersion;
        const effectiveConfig: NormalizedMCPConformanceConfig =
          config.protocolVersion === undefined &&
          negotiatedProtocolVersion !== undefined &&
          isKnownProtocolVersion(negotiatedProtocolVersion)
            ? {
                ...config,
                protocolVersion: negotiatedProtocolVersion,
                era: eraForProtocolVersion(negotiatedProtocolVersion),
              }
            : config;
        negotiationProbes.settle(effectiveConfig.era);

        // A listing that failed is not an empty listing: checks that would
        // call "nothing to test" on an empty one must know the difference.
        const unlisted: SurfaceListing[] = [];
        const listingErrors = new Map<SurfaceListing, unknown>();
        async function readListing<T>(
          listing: SurfaceListing,
          read: (
            manager: MCPClientCheckContext["manager"],
            params: ListToolsParams
          ) => Promise<T>
        ) {
          try {
            return await read(manager, {
              serverId,
              signal: config.signal,
              cacheMode: "bypass",
              onMethodUnavailable: (error) => listingErrors.set(listing, error),
            });
          } catch (error) {
            listingErrors.set(listing, error);
            unlisted.push(listing);
            return undefined;
          }
        }
        const [
          toolsResult,
          promptsResult,
          resourcesResult,
          availableResourceTemplates,
        ] = await Promise.all([
          readListing("tools", listTools),
          readListing("prompts", listPrompts),
          readListing("resources", listResources),
          safeListResourceTemplates(
            { manager, serverId },
            config.signal,
            (error) => {
              listingErrors.set("resourceTemplates", error);
              unlisted.push("resourceTemplates");
            }
          ),
        ]);

        config.signal?.throwIfAborted();

        // A server may answer a list method with an unusable payload; the
        // snapshot models "nothing discovered" rather than throwing, so a
        // missing optional surface never aborts the run.
        const tools = toolsResult?.tools ?? [];
        const prompts = promptsResult?.prompts ?? [];
        const resources = resourcesResult?.resources ?? [];

        const surface: MCPServerSurfaceSnapshot = {
          tools,
          toolNames: tools.map((tool) => tool.name),
          promptNames: prompts.map((prompt) => prompt.name),
          resourceUris: resources.map((resource) => resource.uri),
          resourceTemplateUris: availableResourceTemplates,
          serverCapabilities: initializationInfo?.serverCapabilities as
            Record<string, unknown> | undefined,
          unlisted,
        };

        const ctx: MCPClientCheckContext = {
          manager,
          client,
          serverId,
          config: effectiveConfig,
          initializationInfo,
          connectDurationMs,
          listingErrors,
          recorder,
          availableTools: surface.toolNames,
          availablePrompts: surface.promptNames,
          promptArguments: Object.fromEntries(
            prompts.map((prompt) => [
              prompt.name,
              (prompt.arguments ?? []).map((argument) => argument.name),
            ])
          ),
          requiredPromptArguments: Object.fromEntries(
            prompts.map((prompt) => [
              prompt.name,
              (prompt.arguments ?? [])
                .filter((argument) => argument.required === true)
                .map((argument) => argument.name),
            ])
          ),
          availableResources: surface.resourceUris,
          availableResourceTemplates,
          unlisted,
        };

        // Readiness is advisory and must not perturb the verdict, so it is
        // gathered before the checks run and never consulted again.
        const readiness = await collectClientAdvice(ctx, surface);

        if (selectedClientChecks.length === 0) {
          return { checks: [], config: effectiveConfig, surface, readiness };
        }

        const results = await runSelectedClientChecks(
          selectedClientChecks,
          ctx
        );

        return {
          checks: results,
          config: effectiveConfig,
          surface,
          readiness,
        };
      },
      {
        clientName: config.clientName,
        timeout: config.checkTimeout,
        signal: config.signal,
      }
    );
  } catch (error) {
    config.signal?.throwIfAborted();
    if (error instanceof DiscoveryResultError) {
      const version = error.protocolVersion;
      if (version && isKnownProtocolVersion(version)) {
        config = {
          ...config,
          protocolVersion: version,
          era: eraForProtocolVersion(version),
        };
      }
      negotiationProbes.settle(config.era);
      const handshake = selectedClientChecks.find(
        (check) => check.id === "modern-client-handshake"
      );
      // If no client check applies (by era or by first version), one must
      // still carry the discovery error or the report can say "passed"
      // without connecting.
      const discoveryBlocker = selectedClientChecks.some(
        (check) => !eraGate(check, config.era, config.protocolVersion)
      )
        ? undefined
        : selectedClientChecks[0];
      return {
        config,
        readiness: [],
        checks: selectedClientChecks.map((check) => {
          if (check === handshake) {
            return failedResult(
              check,
              Date.now() - connectStartedAt,
              error.message
            );
          }
          if (check === discoveryBlocker) {
            return couldNotRunResult(check, error.message);
          }
          return (
            eraGate(check, config.era, config.protocolVersion) ??
            (handshake
              ? blockedResult(check, handshake)
              : couldNotRunResult(check, error.message))
          );
        }),
        connectFailedCheck: handshake && {
          id: handshake.id,
          title: handshake.title,
        },
      };
    }
    negotiationProbes.settle();
    // Refused for credentials on an Auto run: the connection that would have
    // negotiated the era never completed, so the era is UNKNOWN — not the
    // legacy default. Gating against that default would report the other
    // era's checks `not-applicable`, a verdict about a server this run never
    // reached. Every selected check, client or raw, could not run, and the raw
    // probes do not run against a guessed era. A pinned run knows its era and
    // keeps era gating below.
    if (config.protocolVersion === undefined && isAuthorizationRefusal(error)) {
      return {
        checks: [...selectedCheckIds].map((id) =>
          couldNotRunResult(
            selectedClientChecks.find((check) => check.id === id) ?? {
              id,
              category: CHECK_CATEGORY_BY_ID.get(id) ?? "protocol",
              ...PROTOCOL_CHECK_CATALOG[id],
            },
            AUTHORIZATION_REQUIRED_MESSAGE,
            loginRequiredDetails(error, protocolCredentials(config))
          )
        ),
        config,
        readiness: [],
        authorizationRefused: true,
      };
    }

    // The server refused the pinned version (see `version-refusal.ts`).
    const refused = pinRefusalChecks(error, {
      config,
      selectedCheckIds,
      selectedClientChecks,
      categoryOf: (id) => CHECK_CATEGORY_BY_ID.get(id) ?? "protocol",
    });
    const discovery =
      refused && config.era === "modern"
        ? negotiationProbes.discovery
        : undefined;
    const discoveryFailure = pinnedDiscoveryFailure(discovery);
    if (refused && !discoveryFailure) {
      return { checks: refused, config, readiness: [], versionRefused: true };
    }

    // A raw-only Auto run has no client-backed check on which to report a
    // failed negotiation. Reject the run instead of silently executing raw
    // checks with the legacy default after detection failed.
    if (selectedClientChecks.length === 0) {
      throw error;
    }

    const checks: MCPCheckResult[] = [];
    const connectDurationMs = Date.now() - connectStartedAt;

    // Era gate applies even when the connection could not be established: an
    // era-inapplicable check is a deterministic era-skip, never a failure. On a
    // modern run a connect error must NOT surface a legacy-only check (e.g.
    // `server-initialize`) as failed, or `result.passed` goes false for a check
    // that does not apply to the run's era. The surfaced connect failure is
    // pinned to the first ERA-APPLICABLE check (in legacy that is
    // `selectedClientChecks[0]`, byte-identical to the pre-era-awareness path).
    const firstApplicableCheck = selectedClientChecks.find(
      (check) => !eraGate(check, config.era, config.protocolVersion)
    );

    // Refused for credentials on a PINNED run: the era is the pin, so era
    // gating still holds, and every applicable client check could not run —
    // `incomplete` rather than `failed`. The raw probes run as usual and any
    // 401 they see is reclassified the same way. A selection where no check
    // applies (by era or by first version) still anchors one result on the
    // first check, so the refusal can never vanish into a `passed` run.
    if (isAuthorizationRefusal(error)) {
      const refused = (check: MCPClientCheckDefinition) =>
        couldNotRunResult(
          check,
          AUTHORIZATION_REQUIRED_MESSAGE,
          loginRequiredDetails(error, protocolCredentials(config))
        );
      return {
        checks: selectedClientChecks.map((check, index) =>
          !firstApplicableCheck && index === 0
            ? refused(check)
            : (eraGate(check, config.era, config.protocolVersion) ??
              refused(check))
        ),
        config,
        readiness: [],
      };
    }

    // Degenerate selection: NO selected client check applies to the pin — on a
    // modern pin every one is legacy-only, and on a legacy pin every one starts
    // at a later revision (`CHECK_FIRST_PROTOCOL_VERSION`). There is no
    // applicable check to pin the connect failure to (`firstApplicableCheck`
    // is undefined). The normal loop below would skip all of them and the
    // connection error would vanish — the run could report `passed` despite
    // never connecting. Anchor the failure on the first selected check so a
    // genuine connect failure ALWAYS surfaces as at least one failed result.
    if (!firstApplicableCheck) {
      const anchor = selectedClientChecks[0]!;
      return {
        checks: selectedClientChecks.map((check, index) =>
          index === 0
            ? failedResult(
                check,
                connectDurationMs,
                discoveryFailure ?? errorMessage(error),
                undefined,
                error
              )
            : (eraGate(check, config.era, config.protocolVersion) ??
              blockedResult(check, anchor))
        ),
        config,
        readiness: [],
        discover: discoveryFailure ? discovery : undefined,
        connectFailedCheck: { id: anchor.id, title: anchor.title },
      };
    }

    for (const check of selectedClientChecks) {
      const eraSkip = eraGate(check, config.era, config.protocolVersion);
      if (eraSkip) {
        checks.push(eraSkip);
        continue;
      }

      if (
        check.id === "server-initialize" ||
        check.id === firstApplicableCheck?.id
      ) {
        checks.push(
          failedResult(
            check,
            connectDurationMs,
            discoveryFailure ?? errorMessage(error),
            undefined,
            error
          )
        );
      } else {
        checks.push(blockedResult(check, firstApplicableCheck));
      }
    }

    return {
      checks,
      config,
      readiness: [],
      discover: discoveryFailure ? discovery : undefined,
      connectFailedCheck: {
        id: firstApplicableCheck.id,
        title: firstApplicableCheck.title,
      },
    };
  }
}

/** What the protocol suite sends to authenticate. */
function protocolCredentials(
  config: NormalizedMCPConformanceConfig
): ConformanceCredentialSource {
  return { accessToken: config.accessToken, headers: config.customHeaders };
}

/**
 * A raw probe that "failed" or could not run on a 401 graded the authorization
 * layer, not the MCP behaviour it names (a missing JSON-RPC error object, an
 * initialize that did not return a session). The server asked for a login,
 * which is the caller's setup to fix, so the check is "Not run" at no cost.
 * The original message stays in `details` for the record.
 */
function reclassifyUnauthorizedProbe(
  check: MCPCheckResult,
  credentials: ConformanceCredentialSource
): MCPCheckResult {
  if (check.status === "passed" || !isUnauthorizedProbe(check.details)) {
    return check;
  }
  if (
    check.status === "skipped" &&
    (check.skipReason !== "could-not-run" || isMissingInputCheck(check))
  ) {
    return check;
  }
  return couldNotRunResult(check, AUTHORIZATION_REQUIRED_MESSAGE, {
    ...check.details,
    ...loginRequiredDetails(undefined, credentials),
    ...(check.status === "failed"
      ? { probeFailure: check.error?.message }
      : { probeReason: check.error?.message }),
  });
}

export class MCPConformanceTest {
  private readonly config: NormalizedMCPConformanceConfig;
  private readonly suppressTelemetry: boolean;

  constructor(config: MCPConformanceConfig) {
    this.config = normalizeMCPConformanceConfig(config);
    // The normalized config drops it, so read it from the caller's config.
    this.suppressTelemetry = config.__suppressTelemetry === true;
  }

  async run(): Promise<MCPConformanceResult> {
    this.config.signal?.throwIfAborted();
    if (!this.suppressTelemetry)
      void captureConformanceRun("sdk", { suite: "protocol", mode: "single" });
    const startedAt = Date.now();
    const selectedCheckIds = buildCheckSelection(this.config);
    // The schema and metadata checks share one record across all families.
    const recorder = new WireObservationRecorder();
    const clientRun = await runClientChecks(
      this.config,
      selectedCheckIds,
      recorder
    );

    this.config.signal?.throwIfAborted();
    const rawContext: RawHttpCheckContext = {
      config: clientRun.config,
      serverUrl: clientRun.config.serverUrl,
      fetchFn: clientRun.config.fetchFn,
      surface: clientRun.surface,
      recorder,
      connectFailedCheck: clientRun.connectFailedCheck,
      discover: clientRun.discover,
    };

    // A refused run (an Auto run's credentials, or a pinned version) already
    // reported every selected check; the raw families get nothing to grade.
    const rawSelection: Set<MCPCheckId> =
      clientRun.authorizationRefused || clientRun.versionRefused
        ? new Set()
        : selectedCheckIds;

    const modernState = { toolsRelisted: 0 };
    const runSessionAdvice =
      !clientRun.versionRefused &&
      rawContext.config.era === "modern" &&
      adviceSelected(rawContext.config, SESSION_ID_ADVICE);
    const [
      protocolChecks,
      securityChecks,
      transportChecks,
      modernChecks,
      rawReadiness,
      sessionProbe,
    ] = await awaitWithSignal(
      Promise.all([
        runProtocolChecks(rawContext, rawSelection),
        runSecurityChecks(rawContext, rawSelection),
        runTransportChecks(rawContext, rawSelection),
        runModernChecks(rawContext, rawSelection, modernState),
        // No advice about a version the server refused.
        clientRun.versionRefused
          ? Promise.resolve<MCPReadinessOutcome[]>([])
          : collectRawAdvice(rawContext),
        runSessionAdvice ? probeSessionId(rawContext) : undefined,
      ]),
      this.config.signal
    );
    this.config.signal?.throwIfAborted();

    if (
      !clientRun.authorizationRefused &&
      !clientRun.versionRefused &&
      rawContext.config.era === "modern" &&
      adviceSelected(rawContext.config, "readiness-subscription-graceful-close")
    ) {
      const advice = await awaitWithSignal(
        subscriptionCloseAdvice(rawContext, modernState),
        this.config.signal
      );
      if (advice) rawReadiness.push(advice);
    }

    // Wait for every family so the schema check sees the whole record.
    const wireSchema = await runWireSchemaCheck(
      rawContext,
      rawSelection,
      recorder
    );

    if (runSessionAdvice) {
      const advice = sessionIdOutcome(
        sessionProbe,
        recorder.sessionIdObservedOn
      );
      if (advice) rawReadiness.push(advice);
    }
    const wireVersion =
      rawContext.config.protocolVersion ?? MODERN_WIRE_VERSION;
    // Only a completed connect has a surface.
    const connected = clientRun.surface !== undefined;
    const checks = [
      ...withRecordedMetadata(
        clientRun.checks,
        recorder.observations,
        clientRun.config.protocolVersion
      ).map((check) =>
        clientRun.versionRefused
          ? check
          : withRecordedUtf8(check, recorder, connected)
      ),
      ...protocolChecks,
      ...securityChecks,
      ...transportChecks,
      // Checks 23, S041, S147 and S233 also grade what the other checks got.
      ...withRecordedServerRequestsOnStream(
        withRecordedInputRequiredMethods(
          withRecordedResultTypes(
            modernChecks,
            recorder.observations,
            wireVersion
          ),
          recorder.observations,
          wireVersion
        ),
        recorder.observations,
        wireVersion,
        recorder.sseStreams
      ),
      ...wireSchema.results,
    ].map((check) =>
      reclassifyUnauthorizedProbe(check, protocolCredentials(this.config))
    );
    // The tally reports EVERYTHING that ran, pending checks included: a report
    // that hid them would misstate what the run did. Only the VERDICT is
    // narrowed to the scored set, below.
    const categorySummary = summarizeChecks(checks);

    // Which of these checks the active profile scores. A check outside the
    // frozen manifest still ran and still shows its verdict in `checks`, but it
    // is excluded from the verdict and from the score: a MUST check added this
    // week must not retroactively fail a server that was green last week.
    const profile = conformanceProfile("mcp-protocol");
    const { scored, pending } = partitionByProfile(checks, profile);

    // A check that COULD NOT RUN is neither a violation nor a pass: the
    // obligation went untested, so the run is `incomplete`. Collapsing that
    // into "nothing failed" is what let a run with unexercised checks report
    // success.
    // An empty SCORED set is not the same fact as an empty CHECK set.
    // `decideConformanceOutcome([])` reports "no checks were selected, so this
    // run establishes nothing" — true for an empty selection, and the exact
    // opposite of what happened when checks ran and every one of them is
    // pending (e.g. `checkIds: ["wire-schema-valid"]`).
    const verdict =
      scored.length === 0 && pending.length > 0
        ? {
            outcome: "incomplete" as const,
            incompleteReason: `all ${pending.length} selected check(s) ran but are unscored by profile ${profile.id}@${profile.version}, so this run establishes no conformance verdict`,
          }
        : decideConformanceOutcome(scored);

    return {
      // Readiness is deliberately absent from this expression: the verdict is
      // a statement about MUSTs only (§15.4).
      passed: verdict.outcome === "passed",
      outcome: verdict.outcome,
      ...(verdict.incompleteReason
        ? { incompleteReason: verdict.incompleteReason }
        : {}),
      serverUrl: this.config.serverUrl,
      // The EFFECTIVE version: the pin, or the negotiated upgrade when the
      // run connected without one. Undefined for an unpinned raw-only run.
      ...(clientRun.config.protocolVersion !== undefined
        ? { protocolVersion: clientRun.config.protocolVersion }
        : {}),
      checks,
      summary:
        pending.length > 0
          ? `${buildSummary(scored)}, ${pending.length} pending (unscored by profile ${profile.id}@${profile.version})`
          : buildSummary(scored),
      durationMs: Date.now() - startedAt,
      categorySummary,
      ...splitReadinessOutcomes([...clientRun.readiness, ...rawReadiness]),
      profile: buildConformanceProfileStamp({
        profile,
        checks,
        protocolVersion: clientRun.config.protocolVersion,
        // Only when the schema pass actually ran: a digest on a run that
        // validated nothing would claim provenance for a measurement that
        // never happened.
        ...(wireSchema.report
          ? {
              schemaDigest: wireSchema.report.schemaDigest,
              ...(wireSchema.report.extensionIds.length > 0
                ? { extensionVersions: wireSchema.report.extensionRevisions }
                : {}),
            }
          : {}),
      }),
    };
  }
}

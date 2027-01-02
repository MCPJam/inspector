/**
 * Composite conformance execution: one requested-suite snapshot, independent
 * Protocol / Apps / Tasks / OAuth runners, and a pooled `ConformanceRunReportV1`.
 *
 * Existing runner classes and `ConformanceReport` v1 stay compatible. Directory
 * readiness is deliberately absent — it grades publisher policy and must never
 * enter the conformance score or CI verdict.
 */

import { MCPAppsConformanceTest } from "./apps-conformance/runner.js";
import type { MCPAppsConformanceConfig } from "./apps-conformance/types.js";
import {
  toConformanceReport,
  type ConformanceReport,
} from "./conformance-reporting.js";
import {
  scoreFromAppsResult,
  scoreFromEventsResult,
  scoreFromOAuthResult,
  scoreFromProtocolResult,
  scoreFromTasksResult,
} from "./conformance-score.js";
import {
  MCPClientManager,
  type MCPServerConfig,
} from "./mcp-client-manager/index.js";
import {
  runEventsConformance,
  type EventsConformanceConfig,
} from "./events-conformance/runner.js";
import {
  createEventsDeadline,
  withEventsSignal,
  type EventsDeadline,
} from "./events-conformance/deadline.js";
import { interruptedEventsResult } from "./events-conformance/interrupted.js";
import { BETA_PROFILE_ID, DRAFT_PROFILE_ID } from "./events/profiles.js";
import { MCPConformanceTest } from "./mcp-conformance/runner.js";
import type { MCPConformanceConfig } from "./mcp-conformance/types.js";
import { OAuthConformanceTest } from "./oauth-conformance/runner.js";
import type { OAuthConformanceConfig } from "./oauth-conformance/types.js";
import { resolveOAuthLoginAuthorizationPlan } from "./oauth-login.js";
import { http1Fetch } from "./http1-fetch.js";
import { MCPTasksConformanceTest } from "./tasks-conformance/runner.js";
import {
  captureConformanceRun,
  type SdkConformanceRunSource,
} from "./telemetry.js";
import {
  resolveRunProtocolVersion,
  requestedRunProtocolVersion,
  serverConfigFetch,
  unresolvedVersionReport,
} from "./conformance-run-version.js";
import { isAuthorizationRefusal } from "./conformance-authorization.js";
import { credentialsFromServerConfig } from "./conformance-login.js";
import type { MCPTasksConformanceConfig } from "./tasks-conformance/types.js";
import {
  buildConformanceRunReport,
  normalizeConformanceSuites,
  type ConformanceRunReportV1,
  type ConformanceSuiteKind,
} from "./conformance-run-types.js";

export {
  buildConformanceRunReport,
  CONFORMANCE_RUN_SCHEMA_VERSION,
  CONFORMANCE_SUITE_KINDS,
  DEFAULT_CONFORMANCE_SUITES,
  normalizeConformanceSuites,
} from "./conformance-run-types.js";
export type {
  ConformanceRunReportV1,
  ConformanceSuiteKind,
} from "./conformance-run-types.js";

export type ConformanceRunProgress = {
  suiteKind: ConformanceSuiteKind;
  status: "running" | "completed" | "failed" | "skipped";
  report?: ConformanceReport;
  error?: string;
};

/**
 * The OAuth suite's config in a run. `registrationStrategy: "auto"` chooses as
 * `oauth login` does, once the run has its protocol version: CIMD exists only
 * from 2025-11-25, so the choice cannot be made before the run pins one.
 */
export type RunConformanceOAuthConfig = Omit<
  OAuthConformanceConfig,
  "registrationStrategy"
> & {
  registrationStrategy: OAuthConformanceConfig["registrationStrategy"] | "auto";
};

export type RunConformanceConfig = {
  /**
   * The target, and the transport every suite dials it through.
   *
   * `baseFetch` is the HTTP config's own seam (see `HttpServerConfig`), and
   * `fetchFn` may ride alongside it. Whichever is set reaches EVERY suite: the
   * apps and tasks suites keep this transport with the resolved run pin, and the protocol
   * suite adopts it as its own `fetchFn` — the one fetch its raw probes and
   * its MCP client both dial through — unless `protocol.fetchFn` names one
   * explicitly. A caller that guards the server config has guarded the run;
   * there is no second place it has to remember.
   */
  server: MCPServerConfig & { fetchFn?: typeof fetch };
  suites?: ConformanceSuiteKind[];
  /** Total budget, including setup and login. Defaults to 300 seconds with Events. */
  runTimeoutSeconds?: number;
  /** One HTTP revision for every suite; absent resolves the shared server pin or Auto once. */
  protocolVersion?: MCPConformanceConfig["protocolVersion"];
  protocol?: Partial<Omit<MCPConformanceConfig, "url" | "command" | "args">>;
  apps?: Partial<Omit<MCPAppsConformanceConfig, "url" | "command" | "args">>;
  tasks?: Partial<Omit<MCPTasksConformanceConfig, "url" | "command" | "args">>;
  events?: Partial<Omit<EventsConformanceConfig, "manager" | "serverId">>;
  oauth?: RunConformanceOAuthConfig;
  /**
   * Enable shared login. Called once on an authorization challenge when OAuth tests are off.
   * The grant replaces shared server credentials. Explicit per-suite credentials take precedence.
   */
  login?: () => Promise<string | undefined>;
  /**
   * Stops the run. Every suite receives it beside its own signal, so aborting
   * it ends the suites still running.
   */
  signal?: AbortSignal;
  engineVersion?: string;
  onTaskProgress?: (report: ConformanceReport) => void;
  onProgress?: (event: ConformanceRunProgress) => void | Promise<void>;
  /**
   * @internal set by a host that counts the run itself (the CLI, the
   * Inspector's suite routes). Wins over `__telemetryRunSource`. See
   * `captureConformanceRun`.
   */
  __suppressTelemetry?: boolean;
  /**
   * @internal the Inspector's label for a run it hosts. Absent means a
   * direct SDK run, labeled `sdk`.
   */
  __telemetryRunSource?: Exclude<SdkConformanceRunSource, "sdk">;
};

function isHeaderRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => typeof entry === "string")
  );
}

function withAccessToken(
  config: RunConformanceConfig,
  accessToken: string
): RunConformanceConfig {
  if (typeof config.server.url !== "string") return config;
  const server = { ...config.server, accessToken };
  delete server.authProvider;
  delete server.refreshToken;
  delete server.clientId;
  delete server.clientSecret;
  const headers = new Headers(server.requestInit?.headers);
  const customHeaders: Record<string, string> = {};
  headers.forEach((value, name) => {
    if (name !== "authorization") customHeaders[name] = value;
  });
  server.requestInit = { ...server.requestInit, headers: customHeaders };
  return { ...config, server };
}

async function runSuite(
  kind: ConformanceSuiteKind,
  config: RunConformanceConfig,
  deadline?: EventsDeadline,
  onAccessToken?: (token: string) => void
): Promise<ConformanceReport> {
  const server = config.server;
  switch (kind) {
    case "protocol": {
      // MCPConformanceConfig names its target `serverUrl`, while
      // MCPServerConfig carries `url`. Spreading the server config verbatim
      // left `serverUrl` undefined and normalization crashed on `.trim()`
      // before dialing anything, so map the HTTP fields explicitly. An absent
      // `protocolVersion` stays absent: the suite then adopts the version the
      // server actually negotiates instead of pinning one.
      const http = server as {
        url?: string | URL;
        accessToken?: string;
        requestInit?: { headers?: unknown };
      };
      const headers = http.requestInit?.headers;
      // THE SERVER CONFIG'S TRANSPORT IS THE SUITE'S TRANSPORT. Mapping the
      // HTTP fields one by one (above) used to drop the caller's fetch on the
      // floor, and `MCPConformanceTest` falls back to the global one: a hosted
      // caller that handed over a DNS-pinned, redirect-revalidating fetch had
      // the apps and tasks suites dial through it while this suite — raw
      // probes and MCP client alike — followed redirects wherever they led.
      // Applied AFTER the `protocol` spread so an explicit `fetchFn: undefined`
      // there cannot quietly unset it; a real `protocol.fetchFn` still wins.
      const fetchFn = config.protocol?.fetchFn ?? serverConfigFetch(server);
      const result = await new MCPConformanceTest({
        ...(http.url !== undefined ? { serverUrl: String(http.url) } : {}),
        ...(http.accessToken !== undefined
          ? { accessToken: http.accessToken }
          : {}),
        ...(isHeaderRecord(headers) ? { customHeaders: headers } : {}),
        ...config.protocol,
        ...(fetchFn ? { fetchFn } : {}),
        ...(config.protocolVersion
          ? { protocolVersion: config.protocolVersion }
          : {}),
        // runConformance counted this run. Last, so no spread undoes it.
        __suppressTelemetry: true,
      } as MCPConformanceConfig).run();
      const report = toConformanceReport(result);
      return { ...report, score: scoreFromProtocolResult(result) };
    }
    case "apps": {
      const result = await new MCPAppsConformanceTest({
        ...server,
        ...config.apps,
        ...(config.protocolVersion && "url" in server
          ? {
              mcpProtocolVersion: config.protocolVersion,
              supportedProtocolVersions: [config.protocolVersion],
            }
          : {}),
        __suppressTelemetry: true,
      } as MCPAppsConformanceConfig).run();
      const report = toConformanceReport(result);
      return { ...report, score: scoreFromAppsResult(result) };
    }
    case "tasks": {
      const result = await new MCPTasksConformanceTest({
        ...server,
        ...config.tasks,
        ...(config.protocolVersion && "url" in server
          ? {
              mcpProtocolVersion: config.protocolVersion,
              supportedProtocolVersions: [config.protocolVersion],
            }
          : {}),
        __suppressTelemetry: true,
      } as MCPTasksConformanceConfig).run(
        config.onTaskProgress
          ? (partial) =>
              config.onTaskProgress?.({
                ...toConformanceReport(partial),
                score: scoreFromTasksResult(partial),
              })
          : undefined
      );
      const report = toConformanceReport(result);
      return { ...report, score: scoreFromTasksResult(result) };
    }
    case "oauth": {
      if (!config.oauth) {
        throw new Error(
          "OAuth is opt-in: pass an oauth config with an explicit auth strategy"
        );
      }
      const oauth = await resolveOAuthRegistration({
        ...config.oauth,
        ...(config.protocolVersion
          ? { protocolVersion: config.protocolVersion }
          : {}),
      });
      const negotiateAfterLogin =
        config.login &&
        !requestedRunProtocolVersion(config) &&
        server.url === oauth.serverUrl;
      const result = await new OAuthConformanceTest(
        { ...oauth, __suppressTelemetry: true },
        {
          resolveAuthenticatedVersion: negotiateAfterLogin
            ? (token) =>
                resolveRunProtocolVersion(withAccessToken(config, token))
            : undefined,
        }
      ).run();
      if (result.credentials?.accessToken) {
        onAccessToken?.(result.credentials.accessToken);
      }
      const report = toConformanceReport(result);
      return { ...report, score: scoreFromOAuthResult(result) };
    }
    case "events": {
      const serverId = "events-conformance-target";
      const manager = new MCPClientManager(
        {},
        {
          defaultClientName: "mcpjam-events-conformance",
          ...(config.protocolVersion && "url" in server
            ? {
                defaultSupportedProtocolVersions: [config.protocolVersion],
              }
            : {}),
        }
      );
      try {
        const serverConfig =
          config.protocolVersion && "url" in server
            ? {
                ...server,
                supportedProtocolVersions: [config.protocolVersion],
              }
            : server;
        const signal = config.events?.signal;
        await withEventsSignal(signal, () =>
          manager.connectToServer(serverId, serverConfig, { signal })
        );
        const profile =
          config.events?.profile ??
          ((
            await withEventsSignal(signal, () =>
              manager.ensureEventsSupport(serverId)
            )
          ).beta
            ? BETA_PROFILE_ID
            : DRAFT_PROFILE_ID);
        const result = await runEventsConformance({
          ...config.events,
          runTimeoutSeconds: config.runTimeoutSeconds,
          remainingRunTimeoutMs: deadline?.remainingMs(),
          profile,
          manager,
          serverId,
          __suppressTelemetry: true,
        });
        const report = toConformanceReport(result);
        return { ...report, score: scoreFromEventsResult(result) };
      } finally {
        await manager.disconnectAllServers();
      }
    }
  }
}

/** Each suite's config with the run's signal joined to the suite's own. */
function withRunSignal(config: RunConformanceConfig): RunConformanceConfig {
  const run = config.signal;
  if (!run) return config;
  const join = (own: AbortSignal | undefined) =>
    own ? AbortSignal.any([run, own]) : run;
  return {
    ...config,
    protocol: { ...config.protocol, signal: join(config.protocol?.signal) },
    apps: { ...config.apps, signal: join(config.apps?.signal) },
    tasks: { ...config.tasks, signal: join(config.tasks?.signal) },
    ...(config.events
      ? { events: { ...config.events, signal: join(config.events.signal) } }
      : { events: { signal: run } }),
    ...(config.oauth
      ? { oauth: { ...config.oauth, signal: join(config.oauth.signal) } }
      : {}),
  };
}

/**
 * Settle `"auto"` with `oauth login`'s plan at the version the suite will run:
 * pre-registered credentials when the caller gave them, else what the
 * authorization server advertises (CIMD, then DCR). A blocked plan throws, and
 * the run reports the suite as one that could not run.
 */
async function resolveOAuthRegistration(
  oauth: RunConformanceOAuthConfig
): Promise<OAuthConformanceConfig> {
  const { registrationStrategy } = oauth;
  if (registrationStrategy !== "auto") {
    return { ...oauth, registrationStrategy };
  }
  const plan = await resolveOAuthLoginAuthorizationPlan({
    ...oauth,
    registrationStrategy: undefined,
    registrationMode: "auto",
    // This probe dials the MCP server before the OAuth suite applies its own
    // default, so it gets the same one: HTTP/1.1 where Node's fetch would
    // negotiate HTTP/2 (see `http1-fetch.ts`).
    fetchFn: oauth.fetchFn ?? http1Fetch,
  });
  if (plan.status !== "ready" || !plan.registrationStrategy) {
    throw new Error(plan.blockers[0] ?? plan.summary);
  }
  return {
    ...oauth,
    registrationStrategy: plan.registrationStrategy,
    client: {
      ...oauth.client,
      ...(plan.clientIdMetadataUrl
        ? { clientIdMetadataUrl: plan.clientIdMetadataUrl }
        : {}),
    },
  };
}

/**
 * Run the requested suites independently (Protocol, Apps, and Tasks in
 * parallel; OAuth only when configured) and pool the existing v1 reports.
 */
export async function runConformance(
  config: RunConformanceConfig
): Promise<ConformanceRunReportV1> {
  const requestedSuites = normalizeConformanceSuites(config.suites);
  const events = requestedSuites.includes("events") ? config.events : undefined;
  const runTimeoutSeconds =
    config.runTimeoutSeconds ?? events?.runTimeoutSeconds;
  const deadline =
    requestedSuites.includes("events") || runTimeoutSeconds !== undefined
      ? createEventsDeadline({
          signal: config.signal,
          runTimeoutSeconds,
          remainingRunTimeoutMs: events?.remainingRunTimeoutMs,
        })
      : undefined;
  try {
    return await runSuites(
      withRunSignal({
        ...config,
        runTimeoutSeconds,
        signal: deadline?.signal ?? config.signal,
      }),
      requestedSuites,
      deadline
    );
  } finally {
    deadline?.dispose();
  }
}

async function runSuites(
  config: RunConformanceConfig,
  requestedSuites: ConformanceSuiteKind[],
  deadline?: EventsDeadline
): Promise<ConformanceRunReportV1> {
  if (requestedSuites.includes("oauth") && !config.oauth) {
    throw new Error(
      "OAuth is opt-in and requires an explicit supported auth strategy"
    );
  }
  // One event for the whole run; every inner suite is told to stay quiet.
  if (!config.__suppressTelemetry) {
    void captureConformanceRun(config.__telemetryRunSource ?? "sdk", {
      suite: "run",
      mode: "suite",
    });
  }
  const startedAt = Date.now();
  const reports: Partial<Record<ConformanceSuiteKind, ConformanceReport>> = {};
  const bounded = <T>(work: () => Promise<T>) =>
    deadline ? deadline.run(work) : work();
  const progress = async (event: ConformanceRunProgress) => {
    if (!config.onProgress || deadline?.signal.aborted) return;
    try {
      await bounded(async () => config.onProgress?.(event));
    } catch (error) {
      if (!deadline?.signal.aborted) throw error;
    }
  };
  const beforeEvents = () =>
    toConformanceReport(
      interruptedEventsResult({
        checkIds: config.events?.checkIds,
        ruleChecks: config.events?.ruleChecks,
        pushAndShoulds: config.events?.pushAndShoulds,
        target: "events-conformance-target",
        profile: config.events?.profile ?? DRAFT_PROFILE_ID,
        startedIds: new Set(),
        timedOut: deadline?.timedOut() ?? false,
        durationMs: Date.now() - startedAt,
      })
    );
  let independent = requestedSuites.filter((kind) => kind !== "oauth");
  async function runOAuthSuite() {
    await progress({ suiteKind: "oauth", status: "running" });
    try {
      const report = await bounded(() =>
        runSuite("oauth", config, deadline, (token) => {
          if (
            config.login &&
            "url" in config.server &&
            String(config.server.url) === config.oauth?.serverUrl
          ) {
            config = withAccessToken(config, token);
          }
        })
      );
      reports.oauth = report;
      await progress({
        suiteKind: "oauth",
        status: "completed",
        report,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await progress({
        suiteKind: "oauth",
        status: "failed",
        error: message,
      });
    }
  }

  const oauthSelected = requestedSuites.includes("oauth");
  const requestedVersion = requestedRunProtocolVersion(config);
  if (config.login && oauthSelected) {
    if (requestedVersion)
      config = { ...config, protocolVersion: requestedVersion };
    await runOAuthSuite();
  }
  try {
    // OAuth-only runs acquire their own credentials before contacting MCP.
    if (
      independent.length > 0 ||
      (!config.login && requestedVersion !== undefined)
    ) {
      let protocolVersion;
      try {
        protocolVersion = await bounded(() =>
          resolveRunProtocolVersion(config, Boolean(config.login))
        );
      } catch (error) {
        if (!config.login || oauthSelected || !isAuthorizationRefusal(error)) {
          throw error;
        }
        const token = await bounded(config.login);
        if (!token) throw error;
        config = withAccessToken(config, token);
        protocolVersion = await bounded(() =>
          resolveRunProtocolVersion(config, true)
        );
      }
      config = { ...config, protocolVersion };
    }
  } catch (error) {
    const canRunOAuth =
      requestedVersion === undefined && !config.protocol?.signal?.aborted;
    for (const kind of requestedSuites.filter(
      (kind) => kind !== "oauth" || (!config.login && !canRunOAuth)
    )) {
      const report =
        kind === "events" && deadline?.signal.aborted
          ? beforeEvents()
          : unresolvedVersionReport(
              kind,
              error,
              credentialsFromServerConfig(config.server)
            );
      reports[kind] = report;
      await progress({
        suiteKind: kind,
        status: "completed",
        report,
      });
    }
    independent = [];
  }

  await Promise.all(
    independent.map(async (kind) => {
      await progress({ suiteKind: kind, status: "running" });
      try {
        // Events returns completed checks and closes its listeners on abort.
        const report =
          kind === "events"
            ? await runSuite(kind, config, deadline)
            : await bounded(() => runSuite(kind, config, deadline));
        reports[kind] = report;
        await progress({
          suiteKind: kind,
          status: "completed",
          report,
        });
      } catch (error) {
        if (
          kind === "events" &&
          config.events?.signal?.aborted &&
          !reports.events
        ) {
          reports.events = beforeEvents();
        }
        const message = error instanceof Error ? error.message : String(error);
        await progress({
          suiteKind: kind,
          status: "failed",
          error: message,
        });
      }
    })
  );

  if (!config.login && oauthSelected && !reports.oauth) {
    await runOAuthSuite();
  }

  return buildConformanceRunReport({
    requestedSuites,
    reports,
    startedAt,
    engineVersion: config.engineVersion,
  });
}

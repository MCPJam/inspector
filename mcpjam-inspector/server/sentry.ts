import * as Sentry from "@sentry/node";
import { ignoreProjectsRequestSpan } from "./utils/projects-transaction.js";
import { buildServerSentryConfig } from "../shared/sentry-config.js";
import {
  withSentryBoundary,
} from "../shared/strict-sentry.js";
import {
  serverBuildSurface,
  strictServerSentryOptions,
} from "./utils/strict-sentry-options.js";
import { resolveAppVersion, resolveEnvironment } from "./utils/log-events.js";

/**
 * Sentry for the standalone Hono server (hosted, npx, Docker).
 *
 * MUST be an explicit call, not an import side-effect: `server/index.ts` loads
 * `.env` in its module body (`loadInspectorEnv`), and an import-time init would
 * be hoisted above that and read an empty environment. `index.ts` calls this
 * immediately after the env load.
 *
 * NOT called under Electron — the main-process `@sentry/electron` SDK already
 * owns the global carrier there, and a second init would fight it. Electron's
 * embedded server inherits that client ONLY while both resolve the same
 * `@sentry/core`: the carrier is keyed by SDK version, so a server-side
 * `@sentry/node` one patch apart from the one `@sentry/electron` pins captures
 * into a carrier with no client and every desktop server error is dropped.
 * `@sentry/node`/`@sentry/react` are pinned to `@sentry/electron`'s version
 * for that reason; `__tests__/sentry-carrier-alignment.test.ts` holds it.
 */
export function initServerSentry(): void {
  // The conventional opt-out for software that runs on the user's own
  // machine. `server/utils/analytics.ts` honors the same variable; anyone who
  // sets it has said no to telemetry, and crash reports are telemetry.
  const dnt = process.env.DO_NOT_TRACK;
  const enabled = !(dnt === "1" || dnt === "true");
  const hosted = process.env.VITE_MCPJAM_HOSTED_MODE === "true";

  Sentry.init({
    ...buildServerSentryConfig({
      environment: resolveEnvironment(),
      release: resolveAppVersion() ?? undefined,
      dist: serverBuildSurface(),
      deployment: hosted ? "hosted" : "self_hosted",
      enabled,
      // Performance tracing off: this turns on for the first time across
      // every self-hosted install, and spans would multiply the quota
      // exposure of a change whose whole point is to see ERRORS.
      tracesSampleRate: 0,
    }),
    // Keep the existing server opt-out without discarding a fraction of errors.
    sampleRate: resolveErrorSampleRate(),
    beforeSend: undefined,
    beforeSendTransaction: undefined,
    beforeBreadcrumb: undefined,
    transport: (options) => withSentryBoundary(
      Sentry.makeNodeTransport(options), strictServerSentryOptions,
      () => ["1", "true"].includes(process.env.DO_NOT_TRACK ?? ""),
      options.recordDroppedEvent,
    ),
    integrations: (defaults) => [
      // `server/index.ts` installs its own `unhandledRejection` handler that
      // deliberately swallows the MCP SDK's "Connection closed" rejections
      // (the SDK rejects every pending promise when a connection drops —
      // routine, not a bug). The default integration would capture them all.
      ...defaults
        .filter(
          (i) =>
            i.name !== "OnUnhandledRejection" && i.name !== "OnUncaughtException",
        )
        .map((integration) =>
          hosted && integration.name === "Http"
            ? Sentry.httpIntegration({
                ignoreIncomingRequests: ignoreProjectsRequestSpan,
              })
            : integration,
        ),
      // Re-added EXPLICITLY with the exit forced on.
      //
      // @sentry/node 8's OnUncaughtException computes
      // `processWouldExit = userProvidedListenersCount === 0` and only exits
      // when `exitEvenIfOtherHandlersAreRegistered || processWouldExit`.
      // `server/index.ts` registers its own `uncaughtException` listener (to
      // mirror the crash into Axiom), so with the v8 default of `false` Sentry
      // would capture the exception and then let the process keep running in
      // an undefined state — silently turning a fail-fast crash into a zombie
      // server that no supervisor restarts.
      Sentry.onUncaughtExceptionIntegration({
        exitEvenIfOtherHandlersAreRegistered: true,
      }),
    ],
  });



  if (!enabled) {
    process.stderr.write(
      "[sentry] DO_NOT_TRACK is set; error reporting disabled\n",
    );
  }
}

function resolveErrorSampleRate(): number {
  // Container platforms can supply blank values. Only explicit zero opts out.
  const raw = process.env.SENTRY_ERROR_SAMPLE_RATE?.trim();
  return raw && Number(raw) === 0 ? 0 : 1;
}

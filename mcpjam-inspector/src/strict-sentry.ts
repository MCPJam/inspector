import * as Sentry from "@sentry/electron/main";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  sentryBuildChunks,
  sentryBuildMetadata,
} from "../server/utils/sentry-build-metadata.js";
import { telemetryOptedOut } from "../shared/sentry-identity.js";
import {
  buildElectronSentryConfig,
  electronBuildSurface,
} from "../shared/sentry-config.js";
import { getDesktopSentryIdentity } from "../shared/desktop-sentry-state.js";
import {
  INSPECTOR_SENTRY_CATALOG,
  withSentryBoundary,
} from "../shared/strict-sentry.js";
import {
  crashReportingIntegrations,
  dropUpdaterInstallSpawnRejection,
} from "./crash-reporting.js";
import type { DesktopOperation } from "../shared/desktop-operation.js";
import type { DesktopStartupFailureCode } from "../shared/desktop-startup-failure.js";

/**
 * Page #mcpjam-alerts: the app still could not start after its automatic
 * restart, so the user is looking at the startup dialog. `surface` and
 * `page_class` are what the alert rule matches; `code` and `port` are the
 * only details the strict boundary lets through.
 *
 * Flushed before returning because the caller shows a blocking dialog and
 * then quits; an event still queued at exit is never sent.
 */
export async function reportDesktopStartupFailure(details: {
  code: DesktopStartupFailureCode;
  port?: number;
}): Promise<void> {
  Sentry.captureMessage(
    "Desktop app could not start after an automatic restart",
    {
      level: "error",
      tags: { surface: "desktop", page_class: "incident" },
      extra: { ...details },
    },
  );
  await Sentry.flush(2000);
}

// Automatic instrumentation stays off. Enable only after an included-span
// budget check. A local environment variable must not enable paid volume.
const startupCapacityVerified = false;
export const desktopRoutes = [...INSPECTOR_SENTRY_CATALOG.routes, "desktop.start"];

export function captureDesktopStartup(row: DesktopOperation): void {
  if (!startupCapacityVerified || row.operation !== "desktop.start" ||
      telemetryOptedOut(process.env.DO_NOT_TRACK, process.env.MCPJAM_TELEMETRY_DISABLED)) return;
  try {
    Sentry.captureEvent(desktopTransaction(row, Date.now()));
  } catch {
    // A failed transport must never turn a successful start into a restart.
    Sentry.getClient()?.recordDroppedEvent("internal_sdk_error", "transaction");
  }
}

export function desktopTransaction(row: DesktopOperation, now: number) {
  return {
    type: "transaction" as const,
    transaction: "desktop.start",
    start_timestamp: (now - row.durationMs) / 1000,
    timestamp: now / 1000,
    contexts: { trace: {
      trace_id: row.trace_id, span_id: row.span_id, op: "function",
      status: row.outcome === "ok" ? "ok" : "internal_error",
    } },
    spans: [],
  };
}

const BUILD_DIRECTORY = ".vite/build";

/**
 * The embedded server and everything else `main.ts` shares or imports lazily
 * run from hashed chunks beside `main.cjs`. Without their names the boundary
 * drops every frame of an error thrown there.
 */
function desktopFrames(root: string) {
  const bundles = [`${BUILD_DIRECTORY}/main.cjs`, ...sentryBuildChunks(root, BUILD_DIRECTORY)];
  const sources = INSPECTOR_SENTRY_CATALOG.files;
  const metadata = sentryBuildMetadata(root, bundles);
  return {
    ...metadata,
    files: [...sources, ...bundles],
    frameAliases: {
      ...Object.fromEntries(
        sources.flatMap((name) => [
          [resolve(root, name), name],
          [pathToFileURL(resolve(root, name)).href, name],
          [`app:///${name}`, name],
        ]),
      ),
      ...metadata.frameAliases,
    },
  };
}

export function initDesktopSentry(input: {
  release: string;
  packaged: boolean;
  root: string;
}): void {
  // Read on the first send: most launches report nothing, and startup should
  // not wait for the chunks to be read.
  let frames: ReturnType<typeof desktopFrames> | undefined;
  const options = () => ({
    ...INSPECTOR_SENTRY_CATALOG,
    routes: desktopRoutes,
    ...(frames ??= desktopFrames(input.root)),
    release: input.release,
    environment: input.packaged ? ("prod" as const) : ("dev" as const),
    platform: "javascript" as const,
    dist: electronBuildSurface(process.platform),
    actorId: getDesktopSentryIdentity()?.id,
  });
  const disabled = () => telemetryOptedOut(process.env.DO_NOT_TRACK, process.env.MCPJAM_TELEMETRY_DISABLED);
  Sentry.init({
    ...buildElectronSentryConfig({
      environment: input.packaged ? "prod" : "dev",
      release: input.release,
      dist: electronBuildSurface(process.platform),
      deployment: "self_hosted",
      enabled: !disabled(),
      tracesSampleRate: 0,
    }),
    ipcMode: Sentry.IPCMode.Both,
    sendDefaultPii: false,
    attachScreenshot: false,
    sendClientReports: true,
    integrations: crashReportingIntegrations,
    beforeSend: dropUpdaterInstallSpawnRejection,
    beforeSendTransaction: undefined,
    beforeBreadcrumb: undefined,
    transport: (config) => withSentryBoundary(
      Sentry.makeElectronTransport(config), options, disabled,
      config.recordDroppedEvent,
    ),
  });
}

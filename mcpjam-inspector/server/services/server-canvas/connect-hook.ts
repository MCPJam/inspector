/**
 * What both connect paths (local `executeLocalServerConnect`, hosted
 * `validateServerCore`) do with a successful connection's inspection.
 *
 * `recordConnectInspection` captures while the connection is live and starts
 * the Convex write in the background; neither connect response waits on
 * Convex. With `server-canvas` off it writes the v2 tool snapshot exactly as
 * before. With it on it writes the v3 snapshot with its capture context, then
 * hands the event to `onCanvasConnect`, which also starts the background
 * probes (`canvas-probes.ts`). `recordConnectInspectionRevision` is the same
 * capture for a caller that waits for the write and keeps its revision.
 */
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference, type FunctionArgs } from "convex/server";
import type {
  CaptureContext,
  MCPClientManager,
  OAuthFlowSummary,
} from "@mcpjam/sdk";
import { getInspectorClientRuntimeConfig } from "../../env.js";
import { exportSingleServerForInspection } from "../../utils/export-helpers.js";
import { logger } from "../../utils/logger.js";
import { getManagerConnections } from "../../utils/mcp-connections.js";
import { captureServerFeatures, type ServerFeatureCapture } from "./capture.js";
import { startCanvasProbes, type CanvasProbeOptions } from "./canvas-probes.js";
import {
  pauseFeatureObservation,
  suppressFeatureObservation,
} from "@mcpjam/sdk";
import { needsConnection } from "./probe-runner.js";
import { rolloutWithin } from "./rollout-within.js";

export interface CanvasConnectEvent {
  /**
   * True for hosted validate. Its manager is ephemeral: the route disconnects
   * it as soon as `validateServerCore` returns, so work that needs the
   * connection must finish before `recordConnectInspection` resolves. The
   * local manager keeps the connection.
   */
  hosted: boolean;
  projectId: string;
  /** Project server id (the Convex `servers` id). */
  serverId: string;
  /** The connection's key in `manager`. */
  managerKey: string;
  manager: MCPClientManager;
  /** The connecting user's bearer for Convex writes; absent means no write. */
  convexBearer: string | undefined;
  serverUrl?: string;
  capture: ServerFeatureCapture;
  /** Non-secret summary of the OAuth flow that preceded this connect. */
  oauthFlow?: OAuthFlowSummary;
}

export interface ConnectInspectionInput
  extends Omit<CanvasConnectEvent, "capture"> {
  /** `resolveServerCanvasRollout` for this request, started early. */
  canvasRollout: Promise<boolean>;
  /** An OAuth connection or credential id for the context; never a token. */
  accountKey?: string;
  /** A cancelled connect stops the capture's listing and skips the write. */
  signal?: AbortSignal;
  logPrefix: string;
}

/**
 * How long the capture waits for a rollout answer still in flight (it asks
 * PostHog and Convex). Past it, this connect takes the off path.
 */
const ROLLOUT_WAIT_MS = 1_000;

/** What the backend recorded: each server's revision, null when it skipped one. */
type RecordedInspection =
  | { status: "rejected"; reason: string }
  | {
      status: "recorded";
      results: Array<{ serverId: string; revisionId: string | null }>;
    };

/** The write's answer, or null when nothing was written. */
type InspectionWrite = Promise<RecordedInspection | null>;

/** `captureContext` and its hash ride with v3 snapshots only. */
const recordFromConnect = makeFunctionReference<
  "mutation",
  {
    projectId: string;
    snapshot: unknown;
    captureContext?: CaptureContext;
    captureContextHash?: string;
  },
  RecordedInspection
>("serverInspections:recordFromConnect");

async function writeInspection(
  convexBearer: string | undefined,
  args: FunctionArgs<typeof recordFromConnect>,
): InspectionWrite {
  // Only `CONVEX_HTTP_URL` is boot-enforced; the convex-client URL is
  // derived from it (suffix swap) by the runtime config helper so that
  // production env (which sets only CONVEX_HTTP_URL) works.
  const { convexUrl } = getInspectorClientRuntimeConfig();
  const bearer = convexBearer?.replace(/^Bearer\s+/i, "");
  if (!convexUrl || !bearer) return null;
  const client = new ConvexHttpClient(convexUrl);
  client.setAuth(bearer);
  return await client.mutation(recordFromConnect, args);
}

function logWriteFailure(input: { logPrefix: string; managerKey: string }) {
  return (error: unknown): null => {
    logger.debug(`[${input.logPrefix}] Failed to persist connect-time inspection`, {
      serverId: input.managerKey,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  };
}

/**
 * Canvas work after a v3 capture: the inspection write with its capture
 * context, then the background probes. Never throws. Resolves at once for a
 * local connect, and for a hosted one with nothing to read on the connection;
 * otherwise a hosted connect waits until the probes are done with its
 * ephemeral connection (at most 3 s), and the rest continues in the background.
 */
export async function onCanvasConnect(
  event: CanvasConnectEvent,
  options: CanvasProbeOptions = {},
): Promise<void> {
  await canvasConnect(event, options);
}

/** `onCanvasConnect`, handing back its write, which it does not wait for. */
async function canvasConnect(
  event: CanvasConnectEvent,
  options: CanvasProbeOptions = {},
): Promise<{ write: InspectionWrite }> {
  const write = writeInspection(event.convexBearer, {
    projectId: event.projectId,
    snapshot: event.capture.snapshot,
    captureContext: event.capture.context,
    captureContextHash: event.capture.contextHash,
  }).catch(
    logWriteFailure({ logPrefix: "server-canvas", managerKey: event.managerKey }),
  );
  // Probe traffic is MCPJam's own: no observation until the probes are done
  // with the connection (HTTP probes never use it).
  const resume = pauseFeatureObservation(event.manager, event.managerKey);
  const probes = startCanvasProbes(event, options);
  void probes.connectionReleased.then(resume);
  if (event.hosted && needsConnection(event)) await probes.connectionReleased;
  // In an object: an async function returning the promise itself would wait for it.
  return { write };
}

/**
 * The account a capture context binds: the caller's account key, else the
 * connection's default account. Observed traffic uses the same rule.
 */
export function captureAccountKey(
  manager: MCPClientManager,
  managerKey: string,
  accountKey?: string,
): string | undefined {
  return (
    accountKey ??
    getManagerConnections(manager)?.[managerKey]?.find(
      (connection) => connection.isDefault,
    )?.connectionId
  );
}

/**
 * Captures the connected server and starts its inspection write. Resolves
 * once the capture is done, with whether the canvas rollout was on for it.
 * Never throws. Observation is paused on the connection until then.
 */
export async function recordConnectInspection(
  input: ConnectInspectionInput,
): Promise<{ canvas: boolean }> {
  const { canvas } = await captureWithoutObservation(input);
  return { canvas };
}

/**
 * `recordConnectInspection` that also waits for the backend write, for a
 * caller that keeps the revision it ran against (an evaluation report's
 * launch). `revisionId` is the server's revision, or null when nothing was
 * recorded: no bearer, a cancelled connect, a snapshot the backend rejected
 * or skipped, or a failed write. Never throws.
 */
export async function recordConnectInspectionRevision(
  input: ConnectInspectionInput,
): Promise<{ canvas: boolean; revisionId: string | null }> {
  const { canvas, write } = await captureWithoutObservation(input);
  const recorded = await write;
  const revisionId =
    recorded?.status === "recorded"
      ? (recorded.results.find((result) => result.serverId === input.serverId)
          ?.revisionId ?? null)
      : null;
  return { canvas, revisionId };
}

function captureWithoutObservation(input: ConnectInspectionInput) {
  return suppressFeatureObservation(input.manager, input.managerKey, () =>
    captureAndRecord(input),
  );
}

async function captureAndRecord(
  input: ConnectInspectionInput,
): Promise<{ canvas: boolean; write: InspectionWrite | null }> {
  const { manager, managerKey, serverId, logPrefix } = input;
  const canvas = await rolloutWithin(input.canvasRollout, ROLLOUT_WAIT_MS);
  if (!canvas) {
    const snapshot = await exportSingleServerForInspection(
      manager,
      managerKey,
      serverId,
      { logPrefix },
    );
    if (input.signal?.aborted) return { canvas, write: null };
    const write = writeInspection(input.convexBearer, {
      projectId: input.projectId,
      snapshot,
    }).catch(logWriteFailure(input));
    return { canvas, write };
  }
  const capture = await captureServerFeatures(manager, managerKey, serverId, {
    accountKey: captureAccountKey(manager, managerKey, input.accountKey),
    logPrefix,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  if (input.signal?.aborted) return { canvas, write: null };
  const { write } = await canvasConnect({
    hosted: input.hosted,
    projectId: input.projectId,
    serverId,
    managerKey,
    manager,
    convexBearer: input.convexBearer,
    ...(input.serverUrl ? { serverUrl: input.serverUrl } : {}),
    capture,
    ...(input.oauthFlow ? { oauthFlow: input.oauthFlow } : {}),
  });
  return { canvas, write };
}

import type { ModelDefinition } from "../../../shared/types";
import {
  GROUNDING_LIMITS,
  mayRunAfterSetup,
  type SetupRecord,
} from "../../../shared/swarm-grounding";
import {
  reportTargetGrounding,
  type PersonaSnapshot,
  type PinnedHostExecutionSpec,
} from "../swarm-agent";
import { logger } from "../../utils/logger";
import { withDeadline } from "../../utils/run-supervisor/deadline";
import { abortableSleep } from "../../utils/run-supervisor/backoff";
import { withSetupSlot } from "./setup-concurrency";
import type { JourneyManagerFactory } from "./swarm-runner";
import { abortable, probeReadOnlyTools } from "./target-discovery";
import {
  runSwarmSetupTurn,
  SwarmSetupError,
  swarmSetupChatSessionId,
} from "./swarm-setup-turn";
import type { SponsoredPlatformFailure } from "../../../shared/swarm-sponsorship";
import {
  isStandingXaaFailure,
  xaaAuthorizationServerStatusOf,
  xaaConnectFailureReasonOf,
} from "../../../shared/xaa-connect-failure";
export async function prepareTargetGrounding(args: {
  runId: string;
  projectId: string;
  target: PinnedHostExecutionSpec;
  persona: PersonaSnapshot;
  goal?: string;
  setupWrites?: boolean;
  modelDefinition: ModelDefinition;
  managerFactory: JourneyManagerFactory;
  convexHttpUrl: string;
  bearer: string;
  /** Re-resolves a fresh bearer after long setup slot waits and before reports. */
  getBearer?: () => Promise<string>;
  signal: AbortSignal;
  /** The target has sponsored conversations (setup and grounding are sponsored). */
  sponsored?: boolean;
  swarmMcpTraffic?: { swarmRunId: string; requestsPerMinute?: number };
  /** True when `signal` aborted because `runTimeoutMs` expired (not Stop Run). */
  isRunTimeout?: () => boolean;
}) {
  if (!args.target.targetId || args.signal.aborted) return;
  const identity = {
    projectId: args.projectId,
    runId: args.runId,
    targetId: args.target.targetId,
    hostId: args.target.hostId,
  };
  let setup: SetupRecord | undefined;
  const report = async (body: Parameters<typeof reportTargetGrounding>[2]) => {
    if (args.signal.aborted) return;
    try {
      const freshBearer = args.getBearer ? await args.getBearer() : args.bearer;
      await reportTargetGrounding(
        args.convexHttpUrl,
        freshBearer,
        body,
        args.signal,
        args.sponsored,
      );
    } catch {
      logger.warn(
        "[swarm.runner] target grounding report unavailable",
        identity,
      );
    }
  };
  if (args.setupWrites) {
    const slotWaitStartedAt = Date.now();
    let acquiredSlot = false;
    const slotArgs = {
      swarmRunId: args.swarmMcpTraffic?.swarmRunId,
      serverIds: [
        ...(args.target.serverIds ?? []),
        ...(args.target.pluginServerIds ?? []),
      ],
      requestsPerMinute: args.swarmMcpTraffic?.requestsPerMinute,
      signal: args.signal,
      onSlotAcquired: (waitedMs: number) => {
        acquiredSlot = true;
        if (waitedMs > 0) {
          logger.info("[swarm.runner] setup slot acquired", {
            ...identity,
            waitedMs,
          });
        }
      },
    };
    const NON_RETRYABLE_REASONS = new Set([
      "queue_full",
      "queue_wait_exhausted",
    ]);
    let platformFailure: SponsoredPlatformFailure | undefined;
    let cause: unknown;
    let fromTargetServer = false;
    try {
      setup = await withSetupSlot(slotArgs, async () => {
        const freshBearer = args.getBearer
          ? await args.getBearer()
          : args.bearer;
        return runSwarmSetupTurn({
          ...args,
          authHeader: `Bearer ${freshBearer}`,
        });
      });
    } catch (error) {
      if (!acquiredSlot && args.isRunTimeout?.()) {
        const slotTimedOut: SetupRecord = {
          status: "failed",
          readiness: "unavailable",
          reason: "queue_wait_exhausted",
          prefix: `swarm-${args.runId.slice(-8)}-`,
          createdEntities: [],
          observedCreatedEntityCount: 0,
          unsupportedClaims: 0,
          missing: [],
          toolCalls: [],
          writeCallsDispatched: 0,
          retried: false,
          admittedWriteTools: [],
          excludedToolCount: 0,
          startedAt: slotWaitStartedAt,
          durationMs: Date.now() - slotWaitStartedAt,
          chatSessionId: swarmSetupChatSessionId(args.runId, args.target),
        };
        try {
          const freshBearer = args.getBearer
            ? await args.getBearer()
            : args.bearer;
          await reportTargetGrounding(
            args.convexHttpUrl,
            freshBearer,
            { ...identity, setup: slotTimedOut },
            undefined,
            args.sponsored,
          );
        } catch {
          logger.warn(
            "[swarm.runner] target grounding report unavailable",
            identity,
          );
        }
        throw new SwarmSetupError(slotTimedOut, undefined, error, false);
      }
      if (!(error instanceof SwarmSetupError)) throw error;
      setup = error.partial;
      platformFailure = error.platformFailure;
      cause = error.cause;
      fromTargetServer = error.fromTargetServer;
      // A refused server sign-in is not retried: a second setup turn signs in
      // again, and an authorization server that refused (or throttled) the
      // first request refuses the second the same way. A sign-in that may
      // clear on the next try (a timeout, say) keeps its retry.
      if (
        !args.signal.aborted &&
        !error.platformFailure &&
        !NON_RETRYABLE_REASONS.has(setup.reason ?? "") &&
        !isStandingXaaFailure(
          xaaConnectFailureReasonOf(cause),
          xaaAuthorizationServerStatusOf(cause),
        ) &&
        setup.writeCallsDispatched === 0
      ) {
        try {
          if (setup.reason === "queue_unavailable") {
            await abortableSleep(
              2_000 + Math.floor(Math.random() * 1_000),
              args.signal,
            );
          }
          setup = await withSetupSlot(slotArgs, async () => {
            const freshBearer = args.getBearer
              ? await args.getBearer()
              : args.bearer;
            return runSwarmSetupTurn({
              ...args,
              authHeader: `Bearer ${freshBearer}`,
              retried: true,
            });
          });
          cause = undefined;
          fromTargetServer = false;
        } catch (retryError) {
          if (!(retryError instanceof SwarmSetupError)) throw retryError;
          setup = retryError.partial;
          platformFailure = retryError.platformFailure;
          cause = retryError.cause;
          fromTargetServer = retryError.fromTargetServer;
        }
      }
    }
    await report({ ...identity, setup });
    if (args.signal.aborted) return;
    if (!mayRunAfterSetup(setup))
      throw new SwarmSetupError(
        setup,
        platformFailure,
        cause,
        fromTargetServer,
      );
    // The target runs on setup's evidence; the reason records that the model's
    // report was unreadable, reported missing data, or claimed unbacked items.
    if (setup.status === "completed" && setup.reason)
      logger.info("[swarm.runner] setup report disregarded", {
        ...identity,
        setupReason: setup.reason,
        missingCount: setup.missing.length,
        unsupportedClaims: setup.unsupportedClaims,
      });
  }
  const deadline = withDeadline(
    args.signal,
    GROUNDING_LIMITS.totalMs,
    "discovery",
  );
  let connection: Awaited<ReturnType<JourneyManagerFactory>> | undefined;
  logger.info("target.discovery.start", identity);
  try {
    connection = await abortable(
      args.managerFactory(args.target).then(async (built) => {
        if (deadline.signal.aborted) {
          await built.dispose();
          throw deadline.signal.reason;
        }
        return built;
      }),
      deadline.signal,
    );
    if (!connection) throw new Error("Target connection unavailable");
    const discovery = await probeReadOnlyTools({
      manager: connection.manager,
      serverIds: connection.connectedServerIds,
      serverNames: connection.connectedServerNames,
      signal: deadline.signal,
    });
    if (args.signal.aborted) return;
    await report({
      ...identity,
      ...discovery,
      ...(setup?.createdEntities.length
        ? { seedFacts: setup.createdEntities }
        : {}),
    });
    logger.info("target.discovery.finish", identity);
  } catch {
    if (!args.signal.aborted) {
      await report({
        ...identity,
        probes: [],
        probedTools: [],
        skippedReason: "connect_failed",
        ...(setup?.createdEntities.length
          ? { seedFacts: setup.createdEntities }
          : {}),
      });
      logger.info("target.discovery.skipped", identity);
    }
  } finally {
    deadline.dispose();
    await connection?.dispose().catch(() => {});
  }
}

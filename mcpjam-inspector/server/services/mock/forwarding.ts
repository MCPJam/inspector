/**
 * A mock's real server as the route hands it to the SDK runtime.
 *
 * - `authorizeForward` asks the backend for the current policy and the
 *   caller's access, on every call and immediately before the dispatch. A read
 *   that fails throws, and the runtime then refuses without dispatching.
 * - The base is contacted only after that answer allows it. The connection is
 *   opened on first use, as the caller, and closed when the request ends.
 * - While forwarding is blocked (or its policy cannot be read), `describe`
 *   and `listTools` answer from the listing pinned when the version was
 *   saved, with no network read of the base.
 */
import type { MCPClientManager, SubscriptionFilterShape } from "@mcpjam/sdk";
import { isRealUnreachable, realUnreachableError, type MockRealServer } from "@mcpjam/sdk/mocks";
import { ErrorCode } from "../../routes/web/errors.js";
import { journeyReferenceVersion } from "../evals/journey-reference-server.js";
import { logger } from "../../utils/logger.js";
import type { PinnedDiscovery, ResolvedMock } from "./backend.js";
import type { OpenReal } from "./connection.js";
import type { MockChangeEvent } from "./event-bus.js";
import { forwardFanOutMessage } from "./forward-fan-out.js";
import { FORWARD_REFUSAL_MESSAGES, type ForwardVerdict } from "./forward-policy.js";
import { feedFromReal } from "./real-changes.js";
import { realServerOn, type LiveRealServer } from "./real-server.js";
import { realRunsToolTasks } from "./request-facts.js";
import type { MockDialProfile } from "./registry.js";
import type { ManagerCallerContext } from "../../routes/web/auth.js";

export interface ForwardingInput {
  resolved: ResolvedMock & { baseServerId: string };
  caller: ManagerCallerContext;
  bearerToken: string;
  profile: MockDialProfile;
  signal: AbortSignal;
  open: OpenReal;
  /** The policy and access check, bound to this request. */
  check: (signal?: AbortSignal) => Promise<ForwardVerdict>;
  /**
   * Takes one forward from the caller's fan-out allowance, or says how long to
   * wait. Set by the in-process door; a limited forward is never dispatched.
   */
  takeForward?: () => { retryAfterSeconds: number } | null;
  /**
   * Set when the request is a 2025-11-25 `tools/call` that asks to run as a
   * task. The real server must take tasks for the call to go on; the choice is
   * logged either way.
   */
  taskCall?: { tool: string };
}

export interface ForwardingReal {
  real: MockRealServer;
  /**
   * Starts sending the real server's change notifications to `publish`, for a
   * 2026-07-28 listen stream. Nothing starts (and the base is not contacted)
   * unless forwarding is allowed right now. Resolves to the stop function, or
   * undefined when nothing was started. Never rejects.
   */
  feedChanges(
    filter: SubscriptionFilterShape,
    publish: (event: MockChangeEvent) => void,
  ): Promise<(() => Promise<void>) | undefined>;
  /** Closes the connection if one was opened. Never throws. */
  close(): Promise<void>;
}

/**
 * A fixed phrase for why the real server could not be opened. The error's own
 * text can carry the server's name or address, and the mock names neither.
 */
function unreachable(error: unknown): Error {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  // A stdio base asks this device before it runs, as for a direct connection;
  // a mock cannot ask, so it says where the person can.
  if (code === ErrorCode.STDIO_COMMAND_APPROVAL_REQUIRED) {
    return new Error(
      "this mock's real server runs a command this device has not approved. Connect the real server from Servers to review and approve it",
    );
  }
  return new Error(
    [status, code].some((n) => n === 401 || n === 403)
      ? "the real server did not accept your sign-in"
      : "the real server could not be opened",
  );
}

/** Closes a connection; a failure to close is logged, never raised. */
async function closeQuietly(manager: Pick<MCPClientManager, "disconnectAllServers">) {
  try {
    await manager.disconnectAllServers();
  } catch (error) {
    logger.debug("[mock-route] closing a connection failed", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Why the sign-in's real-server account cannot be used, if it cannot. A call
 * then fails with this, and never falls back to another account (D18).
 */
export function realAccountProblem(resolved: ResolvedMock): string | undefined {
  const account = resolved.realAccount;
  if (!account || account.state === "ok") return undefined;
  const what = account.state === "removed" ? "was removed" : "needs reconnecting";
  return `Live calls to ${account.serverName ?? "the real server"} use your account ${account.name}, which ${what}. Sign in to the mock again to choose another account.`;
}

export function forwardingRealServer(input: ForwardingInput): ForwardingReal {
  const { resolved } = input;
  const accountProblem = realAccountProblem(resolved);
  // An unusable account reads like blocked forwarding: discovery from the pinned listing, no dispatch.
  const check: ForwardingInput["check"] = async (signal) =>
    accountProblem ? { allowed: false, reason: "no_access" } : input.check(signal);
  const id = resolved.baseServerId;
  const pinned: PinnedDiscovery = resolved.discovery ?? {};
  let opened: Promise<{ manager: MCPClientManager; live: LiveRealServer }> | undefined;

  const connect = () =>
    (opened ??= (async () => {
      const real = await input.open(input);
      try {
        if (journeyReferenceVersion(real.config) !== resolved.baseJourneyReferenceVersion) {
          throw new Error("The mock's Journey reference base identity changed.");
        }
        await real.manager.connectToServer(id, real.config, { signal: input.signal });
      } catch (error) {
        await closeQuietly(real.manager);
        throw error;
      }
      return { manager: real.manager, live: realServerOn(real.manager, id) };
    })());
  const live = async (): Promise<LiveRealServer> => {
    try {
      return (await connect()).live;
    } catch (error) {
      logger.warn("[mock-route] could not open the real server of a mock", {
        mockId: resolved.mockId,
        error: error instanceof Error ? error.name : typeof error,
      });
      const reason = unreachable(error);
      // An approval the person must give is not an outage: it keeps its own words.
      if ((error as { code?: unknown } | null)?.code === ErrorCode.STDIO_COMMAND_APPROVAL_REQUIRED) throw reason;
      throw realUnreachableError(reason);
    }
  };
  /**
   * Discovery while the base is down: the pinned contract serves it, so a
   * mock's own entries and self-contained answers keep working through an
   * outage. A version with nothing pinned has nothing to serve and says the
   * base is unreachable.
   */
  const duringOutage = async <T>(read: () => Promise<T>, pinnedAnswer: () => T): Promise<T> => {
    try {
      return await read();
    } catch (error) {
      if (!resolved.discovery || !isRealUnreachable(error)) throw error;
      logger.warn("[mock-route] the real server is unreachable; serving the pinned listing", {
        mockId: resolved.mockId,
        error: error instanceof Error ? error.name : typeof error,
      });
      return pinnedAnswer();
    }
  };
  const pinnedInfo = () => ({
    capabilities: pinned.capabilities ?? {},
    ...(pinned.serverInfo && { serverInfo: pinned.serverInfo }),
    ...(pinned.instructions !== undefined && { instructions: pinned.instructions }),
  });
  /** Discovery may touch the base only when forwarding is allowed right now. */
  const mayReadBase = async (signal?: AbortSignal) => {
    try {
      return (await check(signal)).allowed;
    } catch (error) {
      logger.warn("[mock-route] the forwarding policy could not be read; serving the pinned listing", {
        mockId: resolved.mockId,
        error: error instanceof Error ? error.name : typeof error,
      });
      return false;
    }
  };

  /**
   * A caller asked to run the tool as a task. The mock forwards the call when
   * the real server runs tool calls as tasks, and refuses otherwise, saying
   * why; both are logged so the choice can be read back.
   */
  const refuseTaskCall = async (tool: string) => {
    if (!input.taskCall) return undefined;
    let opened: Awaited<ReturnType<typeof connect>>;
    try {
      opened = await connect();
    } catch {
      return undefined; // an unreachable base is reported by the call itself, with its own wording
    }
    const takes = realRunsToolTasks(opened.manager.getInitializationInfo(id)?.serverCapabilities);
    logger.info("[mock-route] a task-augmented tool call reached a forward", {
      mockId: resolved.mockId,
      decision: takes ? "forwarded" : "refused",
    });
    if (takes) return undefined;
    return {
      isError: true,
      content: [
        {
          type: "text" as const,
          text: `The real server of this mock does not run tool calls as tasks, so "${tool}" cannot be forwarded as one. Call it again without a task.`,
        },
      ],
    };
  };

  const real: MockRealServer = {
    describe: async (options) =>
      (await mayReadBase(options?.signal))
        ? duringOutage(async () => (await live()).describe(options), pinnedInfo)
        : pinnedInfo(),
    listTools: async (options) =>
      (await mayReadBase(options?.signal))
        ? duringOutage(async () => (await live()).listTools(options), () => pinned.tools ?? [])
        : (pinned.tools ?? []),
    // Every family, from the saved contract; the backend already left out what this caller may not read.
    pinnedListing: async (family) => (pinned[family] ?? []) as never,
    authorizeForward: async (_request, options) => {
      const verdict = await check(options?.signal);
      return verdict.allowed
        ? { allowed: true }
        : { allowed: false, reason: verdict.reason, message: accountProblem ?? FORWARD_REFUSAL_MESSAGES[verdict.reason] };
    },
    callTool: async (call) => {
      const refused = await refuseTaskCall(call.name);
      if (refused) return refused;
      const limited = input.takeForward?.();
      if (limited) {
        // A tool error, so the agent reads it and waits, rather than a failure of the mock.
        return { isError: true, content: [{ type: "text", text: forwardFanOutMessage(limited.retryAfterSeconds) }] };
      }
      return (await live()).callTool(call);
    },
    request: async (request, options) => {
      const limited = input.takeForward?.();
      if (limited) throw new Error(forwardFanOutMessage(limited.retryAfterSeconds));
      return (await live()).request(request, options);
    },
    // A stateless request has no stream to carry a list change to the client.
    onListChanged: () => () => undefined,
  };

  return {
    real,
    feedChanges: async (filter, publish) => {
      if (!(await mayReadBase())) return undefined;
      try {
        const { manager } = await connect();
        return await feedFromReal({ manager, serverId: id, filter, publish });
      } catch (error) {
        logger.warn("[mock-route] could not start a mock's change feed", {
          mockId: resolved.mockId,
          error: error instanceof Error ? error.name : typeof error,
        });
        return undefined;
      }
    },
    close: async () => {
      let connection: Awaited<NonNullable<typeof opened>> | undefined;
      try {
        connection = await opened;
      } catch {
        return; // opening failed, was logged by `live()`, and left nothing to close
      }
      if (connection) await closeQuietly(connection.manager);
    },
  };
}

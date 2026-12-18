import { isAbortError } from "../../../shared/abort-errors.js";
import { logger } from "../../utils/logger.js";
import { deadlineClockOf, runWithDeadline } from "../../utils/run-supervisor/deadline.js";
import { abortable } from "./target-discovery.js";
import { aborted } from "node:util";
import type { ConnectionToolMetadata, MCPClientManager } from "@mcpjam/sdk";
import { classifyToolSafety } from "@mcpjam/sdk/contract";
import { isWidgetToolBlocked } from "@mcpjam/sdk/widget-runtime";
import { findCurrentTool } from "../../utils/browser-harness/current-tool.js";
import {
  getManagerConnections,
  managerAccountsAtRun,
} from "../../utils/mcp-connections.js";

export type ApprovalRoute = {
  connectionForInput?: ConnectionToolMetadata["_connectionForInput"];
  app?: boolean;
  blockModelOnlyCalls?: boolean;
  isCurrentView?: () => boolean;
};
type Call = ApprovalRoute & {
  serverId: string;
  toolName: string;
  input: unknown;
  signal: AbortSignal;
};
type Binding = {
  account?: string;
  label: string;
};
export type PreferenceBinding = (call: Call) => Promise<Binding | undefined | null>;

// Uncertain metadata prevents reuse; only the executor decides whether a route is valid.
async function lookup(resolve: PreferenceBinding, call: Call) {
  try {
    return await runWithDeadline(call.signal, 1500, "discovery", ({ signal }) =>
      abortable(resolve({ ...call, signal }), signal),
    );
  } catch (error) {
    logger.debug("[swarm] Approval metadata unavailable", {
      reason: call.signal.aborted ? "cancelled" :
        deadlineClockOf(error) === "discovery" ? "discovery_timeout" : "lookup_failed",
    });
    return undefined;
  }
}

export function swarmPreferenceBinding(
  managerForSession: () => MCPClientManager | undefined,
  selected: () => readonly string[],
): PreferenceBinding {
  return async ({
    serverId,
    toolName,
    input,
    signal,
    connectionForInput,
    app,
    blockModelOnlyCalls,
  }) => {
    const manager = managerForSession();
    if (!selected().includes(serverId)) return;
    if (!manager) return;
    function current(manager: MCPClientManager) {
      const group = getManagerConnections(manager)?.[serverId];
      const route = connectionForInput?.(input);
      if (connectionForInput && !route) return;
      if (!route && group && group.length !== 1) return;
      const key = route?.key ?? group?.[0]?.key ?? serverId;
      const connection = group?.find((c) => c.key === key);
      if (group && !connection) return;
      if (
        route &&
        (route.serverId !== serverId ||
          route.connectionId !== connection?.connectionId)
      )
        return;
      const account =
        connection?.connectionId ??
        managerAccountsAtRun(manager).find(
          (entry) => entry.serverId === serverId,
        )?.connectionIds[0];
      return { key, account };
    }
    const before = current(manager);
    if (!before) return;
    const tool = await findCurrentTool(manager, before.key, toolName, {
      cacheMode: "bypass",
      signal,
    });
    const after = current(manager);
    if (!selected().includes(serverId)) return;
    if (app && tool && isWidgetToolBlocked(tool._meta, blockModelOnlyCalls)) return;
    if (!after || !tool || before.account !== after.account) return;
    return { account: after.account, label: classifyToolSafety(tool.annotations) };
  };
}

/** One attempt owns this queue. A new binding replaces, never revives, the old answer. */
export class SwarmPreferences {
  private readonly answers = new Map<string, Binding>();
  private readonly pending = new Map<string, Promise<void>>();

  constructor(private readonly resolve: PreferenceBinding) {}

  async decide(call: Call, ask: () => Promise<boolean>, mark: () => void) {
    const key = JSON.stringify([call.serverId, call.toolName]);
    const previous = this.pending.get(key);
    const job = this.answer(key, previous, call, ask, mark);
    const release = () => {
      if (this.pending.get(key) === tail) this.pending.delete(key);
    };
    const tail = job.then(release, release);
    this.pending.set(key, tail);
    return Promise.race([job, aborted(call.signal, job).then(() => false)]);
  }

  private async answer(
    key: string,
    previous: Promise<void> | undefined,
    call: Call,
    ask: () => Promise<boolean>,
    mark: () => void,
  ) {
    const { signal } = call;
    await previous;
    if (signal.aborted) return false;
    try {
      const before = await lookup(this.resolve, call);
      signal.throwIfAborted();
      if (call.isCurrentView?.() === false) {
        this.answers.delete(key);
        return false;
      }
      const saved = this.answers.get(key);
      if (saved && before?.label === "readOnly" && saved.account === before.account) {
        mark();
        return true;
      }
      this.answers.delete(key);
      if (!(await ask())) return false;
      signal.throwIfAborted();
      if (before?.label === "readOnly") {
        const after = await lookup(this.resolve, call);
        if (signal.aborted || call.isCurrentView?.() === false) return false;
        if (after?.label === "readOnly" && before.account === after.account)
          this.answers.set(key, before);
      }
      return true;
    } catch (error) {
      this.answers.delete(key);
      const cancelled = (signal.aborted && signal.reason === error) || isAbortError(error);
      logger.debug("[swarm] Approval decision interrupted", {
        reason: cancelled ? "cancelled" : "decision_failed",
      });
      if (!cancelled) throw error;
      return false;
    }
  }
}

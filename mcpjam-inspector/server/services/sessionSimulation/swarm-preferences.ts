import { aborted } from "node:util";
import type { ConnectionToolMetadata, MCPClientManager } from "@mcpjam/sdk";
import { classifyToolSafety } from "@mcpjam/sdk/contract";
import { isVisibleToModelOnly } from "@mcpjam/sdk/widget-runtime";
import { findCurrentTool } from "../../utils/browser-harness/current-tool.js";
import {
  getManagerConnections,
  managerAccountsAtRun,
} from "../../utils/mcp-connections.js";

export type ApprovalRoute = {
  connectionForInput?: ConnectionToolMetadata["_connectionForInput"];
  app?: boolean;
  isCurrentView?: () => boolean;
  unboundProxy?: boolean;
};
type Call = ApprovalRoute & {
  serverId: string;
  toolName: string;
  input: unknown;
  signal: AbortSignal;
};
type Binding = {
  generation: object | undefined;
  account?: string;
  key: string;
  label: string;
  hints?: string;
};
export type PreferenceBinding = (call: Call) => Promise<Binding | undefined>;

function same(left: Binding | undefined, right: Binding) {
  return (
    left?.generation === right.generation &&
    left?.key === right.key &&
    left.account === right.account &&
    left.label === right.label &&
    left.hints === right.hints
  );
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
  }) => {
    const manager = managerForSession();
    if (!manager || !selected().includes(serverId)) return;
    function current(manager: MCPClientManager) {
      const group = getManagerConnections(manager)?.[serverId];
      const route = connectionForInput?.(input);
      if (connectionForInput && !route) return;
      const key = route?.key ?? serverId;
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
      return { generation: manager.getManagedClient(key), key, account };
    }
    const before = current(manager);
    if (!before) return;
    const tool = await findCurrentTool(manager, before.key, toolName, {
      cacheMode: "bypass",
      signal,
    });
    const after = current(manager);
    if (
      !after ||
      !tool ||
      !selected().includes(serverId) ||
      before.generation !== after.generation ||
      before.key !== after.key ||
      before.account !== after.account ||
      (app && isVisibleToModelOnly(tool._meta))
    )
      return;
    const hints = tool.annotations;
    return {
      ...after,
      label: classifyToolSafety(hints),
      hints: JSON.stringify([hints?.readOnlyHint, hints?.destructiveHint]),
    };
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
    const tail = job.then(() => {});
    this.pending.set(key, tail);
    void tail.then(() => {
      if (this.pending.get(key) === tail) this.pending.delete(key);
    });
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
      // The remote proxy can replace its connection independently of this manager.
      if (call.unboundProxy) {
        this.answers.delete(key);
        return await ask();
      }
      const before = await this.resolve(call);
      signal.throwIfAborted();
      if (!before || call.isCurrentView?.() === false) {
        this.answers.delete(key);
        return false;
      }
      if (
        before.generation &&
        before.label === "readOnly" &&
        same(this.answers.get(key), before)
      ) {
        mark();
        return true;
      }
      this.answers.delete(key);
      if (!(await ask())) return false;
      signal.throwIfAborted();
      const after = await this.resolve(call);
      if (
        signal.aborted ||
        !after ||
        !same(before, after) ||
        call.isCurrentView?.() === false
      )
        return false;
      if (before.generation && before.label === "readOnly")
        this.answers.set(key, before);
      return true;
    } catch {
      // An interrupted or unverifiable binding cannot supply an answer.
      this.answers.delete(key);
      return false;
    }
  }
}

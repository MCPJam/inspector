import { AsyncLocalStorage } from "node:async_hooks";
import type { ToolSet } from "ai";
import type { TurnDispatchScope } from "../services/turn-authorization.js";

const dispatchContextStorage = new AsyncLocalStorage<{
  scope?: TurnDispatchScope;
  abortSignal?: AbortSignal;
}>();

export function currentToolDispatchScope(): TurnDispatchScope | undefined {
  return dispatchContextStorage.getStore()?.scope;
}

export function currentToolDispatchAbortSignal(): AbortSignal | undefined {
  return dispatchContextStorage.getStore()?.abortSignal;
}

export function withToolDispatchScope<T>(
  scope: TurnDispatchScope | undefined,
  dispatch: () => T,
  abortSignal?: AbortSignal,
): T {
  if (!scope && !abortSignal) return dispatch();
  const current = dispatchContextStorage.getStore();
  return dispatchContextStorage.run(
    {
      scope: scope ?? current?.scope,
      abortSignal: abortSignal ?? current?.abortSignal,
    },
    dispatch,
  );
}

export interface ToolDispatchGate {
  run<T>(dispatch: () => T | PromiseLike<T>): Promise<T>;
}

export function createToolDispatchGate(
  authorize: (() => Promise<unknown>) | undefined,
  scope?: TurnDispatchScope,
  abortSignal?: AbortSignal,
): ToolDispatchGate | undefined {
  if (!authorize) return undefined;

  let refused = false;
  let refusal: unknown;

  return {
    run<T>(dispatch: () => T | PromiseLike<T>): Promise<T> {
      if (refused) return Promise.reject(refusal);
      return (async () => {
        try {
          await authorize();
        } catch (error) {
          refused = true;
          refusal = error;
          throw error;
        }
        if (refused) throw refusal;
        abortSignal?.throwIfAborted();
        return withToolDispatchScope(scope, dispatch, abortSignal);
      })();
    },
  };
}

export function withToolDispatchGate(
  tools: ToolSet,
  gate: ToolDispatchGate | undefined,
): ToolSet {
  if (!gate) return tools;

  const guardedTools: ToolSet = {};
  for (const [name, tool] of Object.entries(tools)) {
    const execute = tool.execute;
    if (!execute) {
      guardedTools[name] = tool;
      continue;
    }

    const originalExecute = execute.bind(tool);
    const guardedExecute: typeof execute = (...args) =>
      gate.run(() => originalExecute(...args));
    guardedTools[name] = { ...tool, execute: guardedExecute };
  }
  return guardedTools;
}

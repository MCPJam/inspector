import type { ToolSet } from "ai";

export interface ToolDispatchGate {
  run<T>(dispatch: () => T | PromiseLike<T>): Promise<T>;
}

export function createToolDispatchGate(
  authorize: (() => Promise<unknown>) | undefined,
): ToolDispatchGate | undefined {
  if (!authorize) return undefined;

  let tail: Promise<unknown> = Promise.resolve();
  let refused = false;
  let refusal: unknown;

  return {
    run<T>(dispatch: () => T | PromiseLike<T>): Promise<T> {
      const operation = tail.then(async () => {
        if (refused) throw refusal;
        try {
          await authorize();
        } catch (error) {
          refused = true;
          refusal = error;
          throw error;
        }
        return dispatch();
      });
      tail = operation.then(() => undefined, () => undefined);
      return operation;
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

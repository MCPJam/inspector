import type { MCPClientManager } from "@mcpjam/sdk";
import type { DesktopOperation } from "./desktop-operation.js";

export type ToolDispatchOutcome = Extract<
  DesktopOperation["outcome"],
  "ok" | "failed" | "timeout" | "cancelled"
>;
// Called once per dispatch. The returned function settles it; a dispatch that
// is never settled stays unknown.
type Observe = () => (outcome: ToolDispatchOutcome) => void;

let observer: Observe | undefined;
export function observeDesktopToolDispatches(handler: Observe) {
  observer = handler;
  return () => {
    if (observer === handler) observer = undefined;
  };
}

// A task handle only says the work was accepted, not how it ended.
function resultOutcome(result: object): ToolDispatchOutcome | undefined {
  if ("task" in result) return;
  if ("resultType" in result && result.resultType === "task") return;
  return "isError" in result && result.isError === true ? "failed" : "ok";
}

// The MCP client's own request timeout, or an aborted fetch.
function timedOut(error: unknown) {
  if (!error || typeof error !== "object") return false;
  const { code, name } = error as { code?: unknown; name?: unknown };
  return code === "REQUEST_TIMEOUT" || name === "TimeoutError";
}

function errorOutcome(
  error: unknown,
  signal: AbortSignal | undefined,
): ToolDispatchOutcome {
  if (timedOut(error)) return "timeout";
  if (signal?.aborted) return "cancelled";
  return error instanceof Error && error.name === "AbortError"
    ? "cancelled"
    : "failed";
}

/**
 * Every local dispatch (Tools tab, chat, widgets) goes through `executeTool`,
 * so wrap it once on the local server's manager. Only the outcome label leaves
 * this function: never the tool, server, arguments, result or error.
 */
export function countToolDispatches(
  manager: Pick<MCPClientManager, "executeTool">,
) {
  // Both overloads pass through unchanged, so the arguments stay opaque here.
  const execute = manager.executeTool.bind(manager) as (
    ...args: unknown[]
  ) => Promise<object>;
  async function counted(...args: unknown[]) {
    const settle = observer?.();
    if (!settle) return execute(...args);
    const options = args[3] as
      | { signal?: AbortSignal; request?: { signal?: AbortSignal } }
      | undefined;
    try {
      const result = await execute(...args);
      const outcome = resultOutcome(result);
      if (outcome) settle(outcome);
      return result;
    } catch (error) {
      settle(errorOutcome(error, options?.request?.signal ?? options?.signal));
      throw error;
    }
  }
  manager.executeTool = counted as MCPClientManager["executeTool"];
}

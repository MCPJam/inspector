import type { MCPClientManager } from "@mcpjam/sdk";
import type { DesktopOperation } from "./desktop-operation.js";

export type ToolDispatchOutcome = Extract<
  DesktopOperation["outcome"],
  "ok" | "failed" | "timeout" | "cancelled"
>;
// Called once per dispatch. The returned function settles it; a dispatch that
// is never settled stays unknown.
type Observe = (
  previousDrops: number,
) => ((outcome: ToolDispatchOutcome) => void) | undefined;
type Session = { start: Observe; missed: number };

let observer: Session | undefined;
export function observeDesktopToolDispatches(start: Observe) {
  const session = { start, missed: 0 };
  observer = session;
  return () => {
    if (observer === session) observer = undefined;
  };
}

// Keep failures of the observer separate from failures of the tool. Only the
// number of missed reports survives until the next call in this session.
function record<T>(session: Session, read: () => T): T | undefined {
  try {
    return read();
  } catch {
    session.missed = Math.min(1_000_000, session.missed + 1);
    return undefined;
  }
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
    const session = observer;
    if (!session) return execute(...args);
    const settle = record(session, () => {
      const finish = session.start(session.missed);
      session.missed = 0;
      return finish;
    });
    if (!settle) return execute(...args);
    const options = args[3] as
      { signal?: AbortSignal; request?: { signal?: AbortSignal } } | undefined;
    let result: object;
    try {
      result = await execute(...args);
    } catch (error) {
      record(session, () =>
        settle(
          errorOutcome(error, options?.request?.signal ?? options?.signal),
        ),
      );
      throw error;
    }
    record(session, () => {
      const outcome = resultOutcome(result);
      if (outcome) settle(outcome);
    });
    return result;
  }
  manager.executeTool = counted as MCPClientManager["executeTool"];
}

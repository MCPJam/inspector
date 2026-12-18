import { z } from "zod/v4";
import {
  type Inventory,
  inventoryDecision,
  relayCodes,
  ServerNotConnected,
} from "./client-readiness.js";
import { withAbort } from "./forwarding/execution-gate.js";

const inventory = z.array(
  z.object({
    name: z.string(),
    status: z.enum([
      "connected",
      "failed",
      "disabled",
      "needs-auth",
      "pending",
    ]),
    listed: z.boolean(),
    httpStatus: z.int().min(100).max(999).optional(),
    rpcCode: z.int().optional(),
    relayCode: z.enum(relayCodes).optional(),
  }),
);

export function needsFirstPromptGate(
  client: string | undefined,
  count: number,
) {
  return count > 0 && (client === "claude-code" || client === "codex");
}

const READINESS_MS = 30_000;

export function startupDeadline(startedAt = Date.now(), priorSetupMs = 0) {
  return startedAt + READINESS_MS - priorSetupMs;
}

/** Bound non-cancellable manager work too, and dispose a late connection. */
export async function withinStartup<T>(
  deadlineAt: number | undefined,
  client: string | null | undefined,
  selected: readonly string[] | (() => readonly string[]),
  start: () => Promise<T>,
  disposeLate?: (value: T) => Promise<void>,
): Promise<T> {
  const names = () => (typeof selected === "function" ? selected() : selected);
  if (!deadlineAt || !client || !needsFirstPromptGate(client, names().length))
    return start();
  const remaining = deadlineAt - Date.now();
  const failure = () =>
    new ServerNotConnected(
      client === "codex" ? "Codex" : "Claude Code",
      names().map((name) => ({ name, status: "pending", listed: false })),
    );
  if (remaining <= 0) throw failure();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(failure()), remaining);
  try {
    return await withAbort(
      start().then(async (value) => {
        if (controller.signal.aborted) await disposeLate?.(value);
        return value;
      }),
      controller.signal,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** One deadline from turn setup through discovery, not through persona generation. */
export function firstPromptGate(
  client: string,
  selected: string[],
  generate?: () => Promise<string>,
  names?: Record<string, string>,
  deadlineAt = startupDeadline(),
) {
  const controller = new AbortController();
  const label = (id: string) => names?.[id] ?? id;
  let pending: Inventory[] = selected.map((id) => ({
    name: label(id),
    status: "pending",
    listed: false,
  }));
  let failure: ServerNotConnected | undefined;
  let released = false;
  const expire = () => {
    failure = new ServerNotConnected(client, pending);
    controller.abort(failure);
  };
  const remaining = deadlineAt - Date.now();
  const timer = remaining > 0 ? setTimeout(expire, remaining) : undefined;
  if (remaining <= 0) expire();
  return {
    signal: controller.signal,
    dispose: () => clearTimeout(timer),
    get failure() {
      return failure;
    },
    async accept(
      rows: unknown,
      keys: Record<string, string>,
      signal: AbortSignal,
      projected = false,
    ) {
      signal.throwIfAborted();
      if (Date.now() >= deadlineAt && !released) expire();
      controller.signal.throwIfAborted();
      if (released) throw new Error("Duplicate client inventory");
      const servers = inventory.parse(rows);
      const byKey = new Map(servers.map((server) => [server.name, server]));
      const routes = new Map(
        Object.entries(keys).map(([key, id]) => [id, key]),
      );
      pending = selected.map((id) => {
        const key = routes.get(id);
        // Host-executed servers were already listed by the projection. The
        // bridge additionally checks the relay that carries those tools.
        const row =
          key && projected
            ? { status: "connected", listed: true }
            : key
              ? byKey.get(key)
              : undefined;
        return { status: "pending", listed: false, ...row, name: label(id) };
      });
      const decision = inventoryDecision([...servers, ...pending]);
      if (decision === "wait") return null;
      if (decision === "fail") {
        clearTimeout(timer);
        failure = new ServerNotConnected(client, pending);
        return false;
      }
      released = true;
      clearTimeout(timer);
      return generate ? withAbort(generate(), signal) : true;
    },
  };
}

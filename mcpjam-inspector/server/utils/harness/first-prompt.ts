import { z } from "zod/v4";
import {
  type Inventory,
  inventoryDecision,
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
  }),
);

export function needsFirstPromptGate(
  client: string | undefined,
  count: number,
) {
  return count > 0 && (client === "claude-code" || client === "codex");
}

/** One deadline from turn setup through discovery, not through persona generation. */
export function firstPromptGate(
  client: string,
  selected: string[],
  generate?: () => Promise<string>,
  names?: Record<string, string>,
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
  const timer = setTimeout(() => {
    failure = new ServerNotConnected(client, pending);
    controller.abort(failure);
  }, 30_000);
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

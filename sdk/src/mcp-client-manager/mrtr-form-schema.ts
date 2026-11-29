/**
 * Lets an `ElicitationFormSchemaSelector` answer asynchronously.
 * `executeInputRequiredLeg` resolves every selector result for the round
 * before it calls `validateRoundResponses`, which stays synchronous because it
 * is a public export.
 */

import type { InputResponses } from "@modelcontextprotocol/client";

import type {
  ElicitationFormSchemaSelector,
  MrtrOperationState,
} from "./mrtr-driver.js";

export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

type ResolvedSchema =
  | { ok: true; value: unknown }
  | { ok: false; error: unknown };

/**
 * Runs the selector for every accepted form elicitation this round and awaits
 * any promises, then returns a synchronous selector that replays the results.
 * A selector failure is replayed at the same point `validateRoundResponses`
 * would have hit it, so a missing or unexpected key is still reported first.
 */
export async function resolveFormSchemas(
  state: MrtrOperationState,
  responses: InputResponses,
  selectFormSchema: ElicitationFormSchemaSelector
): Promise<ElicitationFormSchemaSelector> {
  const resolved = new Map<
    Record<string, unknown> | undefined,
    ResolvedSchema
  >();
  const pending = state.pendingInputRequests;
  await Promise.all(
    Object.keys(pending).map(async (key) => {
      const req = pending[key] as {
        method?: string;
        params?: Record<string, unknown>;
      };
      if (req?.method !== "elicitation/create") return;
      if (!Object.prototype.hasOwnProperty.call(responses, key)) return;
      const res = responses[key] as { action?: string };
      if (res?.action !== "accept" || resolved.has(req.params)) return;
      try {
        const value = await selectFormSchema(req.params);
        resolved.set(req.params, { ok: true, value });
      } catch (error) {
        resolved.set(req.params, { ok: false, error });
      }
    })
  );
  return (params) => {
    const entry = resolved.get(params);
    if (entry === undefined) return selectFormSchema(params);
    if (!entry.ok) throw entry.error;
    return entry.value;
  };
}

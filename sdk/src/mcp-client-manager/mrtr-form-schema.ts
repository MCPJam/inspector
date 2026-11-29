/**
 * Lets an `ElicitationFormSchemaSelector` answer asynchronously.
 * `executeInputRequiredLeg` resolves every selector result for the round
 * before it validates content; `validateRoundResponses` stays synchronous
 * because it is a public export.
 */

import type { InputResponses } from "@modelcontextprotocol/client";

import type {
  ElicitationFormSchemaSelector,
  FormSchemaForKey,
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
 * Runs the selector once for every accepted form elicitation this round and
 * awaits any promises, then returns a synchronous lookup that replays each
 * request's own result by its key. A selector failure is replayed at the
 * point validation reaches that request. Call after `checkResponseKeys`.
 */
export async function resolveFormSchemas(
  state: MrtrOperationState,
  responses: InputResponses,
  selectFormSchema: ElicitationFormSchemaSelector
): Promise<FormSchemaForKey> {
  const resolved = new Map<string, ResolvedSchema>();
  const pending = state.pendingInputRequests;
  await Promise.all(
    Object.keys(pending).map(async (key) => {
      const req = pending[key] as {
        method?: string;
        params?: Record<string, unknown>;
      };
      if (req?.method !== "elicitation/create") return;
      const res = responses[key] as { action?: string } | undefined;
      if (res?.action !== "accept") return;
      try {
        resolved.set(key, { ok: true, value: await selectFormSchema(req.params) });
      } catch (error) {
        resolved.set(key, { ok: false, error });
      }
    })
  );
  return (key, params) => {
    const entry = resolved.get(key);
    if (entry === undefined) return selectFormSchema(params);
    if (!entry.ok) throw entry.error;
    return entry.value;
  };
}

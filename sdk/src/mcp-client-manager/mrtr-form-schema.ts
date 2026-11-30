/**
 * Helpers for validating a round's accepted form answers. A form-schema
 * selector may answer asynchronously: `executeInputRequiredLeg` awaits it,
 * one request at a time; `validateRoundResponses` stays synchronous because
 * it is a public export.
 */

import type { InputResponses } from "@modelcontextprotocol/client";

import type { MrtrOperationState } from "./mrtr-driver.js";

export function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/** An accepted form elicitation: its request params and the answered content. */
export interface AcceptedForm {
  key: string;
  params: Record<string, unknown> | undefined;
  content: unknown;
}

/**
 * The round's accepted form elicitations, in pending-request order. Declined
 * and cancelled answers are responses, not errors, and carry no content to
 * validate. Call after `checkResponseKeys`.
 */
export function acceptedForms(
  state: MrtrOperationState,
  responses: InputResponses
): AcceptedForm[] {
  const pending = state.pendingInputRequests;
  return Object.keys(pending).flatMap((key) => {
    const req = pending[key] as {
      method?: string;
      params?: Record<string, unknown>;
    };
    const res = responses[key] as
      { action?: string; content?: unknown } | undefined;
    if (req?.method !== "elicitation/create" || res?.action !== "accept") {
      return [];
    }
    return [{ key, params: req.params, content: res.content ?? {} }];
  });
}

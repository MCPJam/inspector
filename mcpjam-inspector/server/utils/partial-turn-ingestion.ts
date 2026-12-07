/**
 * Posts a stopped or failed turn's trace to `/ingest-partial-turn`. The body
 * carries no transcript, usage or resume state, so the save changes nothing
 * about the conversation it belongs to. Bounded and never throws: it runs
 * while the turn's stream is held open, or after the browser has left.
 */

import { isAbortError } from "@/shared/abort-errors";
import type { SecretScrubber } from "./secrets/secret-scrubber";
import type { PartialTurnTrace } from "../services/chat-turn/partial-turn-save.js";

/** The whole save, the caller's authorization included. */
export const PARTIAL_TURN_BUDGET_MS = 3_000;

export type PartialTurnSkipReason =
  | "no_session"
  | "turn_already_saved"
  | "disabled"
  /** The backend predates the route. */
  | "unsupported";

export type PartialTurnSaveOutcome =
  | { outcome: "saved" }
  | { outcome: "skipped"; reason: PartialTurnSkipReason }
  | {
      outcome: "failed";
      failureKind: "timeout" | "http_error" | "exception";
      status?: number;
    }
  | {
      outcome: "not-attempted";
      reason: "no-convex-url" | "no-auth" | "no-session-id";
    };

export interface PersistPartialTurnOptions {
  chatSessionId?: string;
  sourceType?: "direct" | "scenario";
  projectId?: string;
  scenarioId?: string;
  authHeader?: string;
  secretScrubber?: SecretScrubber;
  /** The trace plus the provenance the conversation save adds to its own. */
  turnTrace: PartialTurnTrace & Record<string, unknown>;
  /** Epoch ms the save must end by; 3 seconds from now when absent. */
  deadline?: number;
}

const SKIP_REASONS = new Set<string>([
  "no_session",
  "turn_already_saved",
  "disabled",
]);

/** `AbortSignal.timeout` fires a `TimeoutError`, which can arrive as a cause. */
function timedOut(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === "TimeoutError") ||
    isAbortError(error)
  );
}

type Attempt =
  | { kind: "settled"; result: PartialTurnSaveOutcome }
  | {
      kind: "transient";
      failureKind: "timeout" | "http_error" | "exception";
      status?: number;
    };

async function attempt(
  url: string,
  authHeader: string,
  body: string,
  timeoutMs: number,
): Promise<Attempt> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: authHeader,
      },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 404) {
      return {
        kind: "settled",
        result: { outcome: "skipped", reason: "unsupported" },
      };
    }
    if (response.status >= 500) {
      return {
        kind: "transient",
        failureKind: "http_error",
        status: response.status,
      };
    }
    if (!response.ok) {
      return {
        kind: "settled",
        result: {
          outcome: "failed",
          failureKind: "http_error",
          status: response.status,
        },
      };
    }
    let json: { saved?: unknown; reason?: unknown } | undefined;
    try {
      json = (await response.json()) as typeof json;
    } catch (error) {
      // The timeout covers the body too; a body cut off by it is retried.
      if (timedOut(error)) return { kind: "transient", failureKind: "timeout" };
      json = undefined;
    }
    if (json?.saved === true)
      return { kind: "settled", result: { outcome: "saved" } };
    if (typeof json?.reason === "string" && SKIP_REASONS.has(json.reason)) {
      return {
        kind: "settled",
        result: {
          outcome: "skipped",
          reason: json.reason as PartialTurnSkipReason,
        },
      };
    }
    return {
      kind: "settled",
      result: {
        outcome: "failed",
        failureKind: "http_error",
        status: response.status,
      },
    };
  } catch (error) {
    return {
      kind: "transient",
      failureKind: timedOut(error) ? "timeout" : "exception",
    };
  }
}

/** One attempt and one retry of a transient failure, before the deadline. */
export async function persistPartialTurnToConvex(
  options: PersistPartialTurnOptions,
): Promise<PartialTurnSaveOutcome> {
  const convexUrl = process.env.CONVEX_HTTP_URL;
  if (!convexUrl) return { outcome: "not-attempted", reason: "no-convex-url" };
  if (!options.chatSessionId) {
    return { outcome: "not-attempted", reason: "no-session-id" };
  }
  const deadline = options.deadline ?? Date.now() + PARTIAL_TURN_BUDGET_MS;
  // The caller's authorization may have used the whole budget.
  if (Date.now() >= deadline) return { outcome: "failed", failureKind: "timeout" };
  if (!options.authHeader)
    return { outcome: "not-attempted", reason: "no-auth" };

  let body: string;
  try {
    const raw = JSON.stringify({
      chatSessionId: options.chatSessionId,
      ...(options.sourceType ? { sourceType: options.sourceType } : {}),
      ...(options.projectId ? { projectId: options.projectId } : {}),
      ...(options.scenarioId ? { scenarioId: options.scenarioId } : {}),
      turnTrace: options.turnTrace,
    });
    // After serialization, as on `/ingest-chat`: every value is in these bytes.
    body = options.secretScrubber
      ? options.secretScrubber.scrubSerializedJson(raw)
      : raw;
  } catch {
    return { outcome: "failed", failureKind: "exception" };
  }

  const url = `${convexUrl}/ingest-partial-turn`;
  let last: Attempt = { kind: "transient", failureKind: "timeout" };
  for (let tries = 0; tries < 2; tries += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    last = await attempt(url, options.authHeader, body, remaining);
    if (last.kind === "settled") return last.result;
  }
  return {
    outcome: "failed",
    failureKind: last.kind === "transient" ? last.failureKind : "exception",
    ...(last.kind === "transient" && last.status !== undefined
      ? { status: last.status }
      : {}),
  };
}

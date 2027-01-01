/**
 * Whether this CLI run may see the conformance checks behind the
 * `conformance-new-checks` flag. The SDK never asks for a flag itself: the
 * CLI resolves the answer here, once per process, and passes it to the SDK
 * as `__newChecks`. Off is the answer whenever anything is missing or fails.
 *
 * The order is the Inspector server's (`feature-flag-source.ts`):
 *
 *   1. `MCPJAM_FEATURE_FLAGS_FILE` names a JSON file: its answer, and PostHog
 *      is never asked.
 *   2. Otherwise `MCPJAM_FEATURE_FLAGS` holds the same JSON object inline.
 *   3. Otherwise, with telemetry off (any of its opt-outs, or its debug mode,
 *      which sends nothing): off, and PostHog is never asked, because asking
 *      sends the install id.
 *   4. Otherwise PostHog, for this install id, without an exposure event and
 *      with a short timeout. No answer in time is off.
 *
 * The JSON is one object of flag key to answer. Only `true` turns the flag
 * on; a missing key, a file that cannot be read and text that is not a JSON
 * object are all off.
 */
import { readFileSync } from "node:fs";
import { PostHog } from "posthog-node";
import {
  activeTelemetryOptions,
  getTelemetryStatus,
  POSTHOG_HOST,
  POSTHOG_KEY,
  setTelemetryEnabled,
  type TelemetryOptions,
} from "./telemetry.js";

/** The SDK's `CONFORMANCE_NEW_CHECKS_FLAG`; a CLI test keeps the two equal. */
export const NEW_CHECKS_FLAG_KEY = "conformance-new-checks";

const DEFAULT_TIMEOUT_MS = 1_500;

export interface NewChecksFlagClient {
  isEnabled(key: string, distinctId: string): Promise<boolean | undefined>;
  close(): void | Promise<void>;
}

export interface NewChecksFlagDependencies {
  env?: NodeJS.ProcessEnv;
  readFile?: (path: string) => string;
  /** The install id PostHog is asked for, or null when telemetry is off. */
  identity?: () => string | null;
  createClient?: (timeoutMs: number) => NewChecksFlagClient;
  timeoutMs?: number;
}

function answerFromJson(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>)[NEW_CHECKS_FLAG_KEY] === true
    );
  } catch {
    return false;
  }
}

function createPostHogClient(timeoutMs: number): NewChecksFlagClient {
  const client = new PostHog(POSTHOG_KEY, {
    host: POSTHOG_HOST,
    featureFlagsRequestTimeoutMs: timeoutMs,
  });
  return {
    isEnabled: (key, distinctId) =>
      client.isFeatureEnabled(key, distinctId, {
        // Asking is not using: no `$feature_flag_called` event.
        sendFeatureFlagEvents: false,
      }),
    close: () => client.shutdown(timeoutMs),
  };
}

/** Whether the client closed. A failed close changes nothing. */
async function closeQuietly(
  client: NewChecksFlagClient | undefined,
): Promise<boolean> {
  try {
    await client?.close();
    return true;
  } catch {
    return false;
  }
}

/**
 * The install id a feature flag may be asked for, or null when it may not be
 * asked at all: telemetry is off for this command, or in debug mode (which
 * sends nothing), or its client was replaced, or no install id could be
 * saved. Asking sends the id, so every telemetry opt-out covers it.
 */
export function telemetryFlagIdentity(
  options?: TelemetryOptions & { commandOptOut?: boolean },
): string | null {
  const resolved = options ?? activeTelemetryOptions();
  // A run whose telemetry client was replaced (a test, an embedding host)
  // does not talk to PostHog, so it must not reach PostHog for a flag either.
  if (!options && resolved.createClient) {
    return null;
  }
  const status = getTelemetryStatus(resolved);
  if (!status.enabled || status.debugMode) {
    return null;
  }
  if (status.installId) {
    return status.installId;
  }
  try {
    return setTelemetryEnabled(true, resolved).installId ?? null;
  } catch {
    return null;
  }
}

async function askPostHog(
  distinctId: string,
  createClient: (timeoutMs: number) => NewChecksFlagClient,
  timeoutMs: number,
): Promise<boolean> {
  let client: NewChecksFlagClient | undefined;
  let timer: NodeJS.Timeout | undefined;
  try {
    client = createClient(timeoutMs);
    const answer = await Promise.race([
      client.isEnabled(NEW_CHECKS_FLAG_KEY, distinctId),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), timeoutMs);
        timer.unref?.();
      }),
    ]);
    return answer === true;
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
    // Not awaited, and its failure dropped: closing must not hold the
    // command up or change the answer.
    void closeQuietly(client);
  }
}

/** One answer, from the first source in the order above that has one. */
export async function resolveNewChecksFlag(
  dependencies: NewChecksFlagDependencies = {},
): Promise<boolean> {
  const env = dependencies.env ?? process.env;

  const filePath = env.MCPJAM_FEATURE_FLAGS_FILE?.trim();
  if (filePath) {
    try {
      const read =
        dependencies.readFile ?? ((path) => readFileSync(path, "utf8"));
      return answerFromJson(read(filePath));
    } catch {
      return false;
    }
  }

  const inline = env.MCPJAM_FEATURE_FLAGS?.trim();
  if (inline) {
    return answerFromJson(inline);
  }

  let distinctId: string | null;
  try {
    distinctId = (dependencies.identity ?? telemetryFlagIdentity)();
  } catch {
    return false;
  }
  if (!distinctId) {
    return false;
  }

  return askPostHog(
    distinctId,
    dependencies.createClient ?? createPostHogClient,
    dependencies.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
}

let resolved = false;
let pending: Promise<boolean> | undefined;

/**
 * Resolve the flag for this process, once. A conformance command awaits this
 * before it reads its options, so everything after it can use
 * {@link newChecksEnabled}.
 */
export function loadNewChecksFlag(
  dependencies?: NewChecksFlagDependencies,
): Promise<boolean> {
  pending ??= resolveNewChecksFlag(dependencies)
    .catch(() => false)
    .then((answer) => {
      resolved = answer;
      return answer;
    });
  return pending;
}

/** The loaded answer. Off until {@link loadNewChecksFlag} has resolved. */
export function newChecksEnabled(): boolean {
  return resolved;
}

/** `{ __newChecks: true }` for an SDK conformance config, or nothing. */
export function newChecksInput(): { __newChecks?: true } {
  return resolved ? { __newChecks: true } : {};
}

/** Tests only: set the answer, or forget it with `undefined`. */
export function setNewChecksFlagForTesting(answer: boolean | undefined): void {
  resolved = answer ?? false;
  pending = answer === undefined ? undefined : Promise.resolve(answer);
}

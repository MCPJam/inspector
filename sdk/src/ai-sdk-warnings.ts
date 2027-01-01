/**
 * Shared AI SDK warning filter and scoped routing for `@mcpjam/sdk` and
 * `@mcpjam/cli`.
 *
 * Drops unactionable AI SDK notices (the adapter `specificationVersion` notice
 * and `@ai-sdk/anthropic`'s unknown-model `maxOutputTokens` notice) and prints
 * every other distinct warning once.
 */

export type AiSdkWarning = {
  type?: string;
  feature?: string;
  message?: string;
  details?: string;
};

export type AiSdkWarningLog = {
  warnings?: AiSdkWarning[];
  provider?: string;
  model?: string;
};

export type AiSdkWarningFilterSettings = {
  fileSetsTemperature?: boolean;
};

/**
 * An AI SDK warning about the SDK's own internals rather than the user's
 * suite or credentials, so printing it only adds noise:
 *
 * - the provider-adapter `specificationVersion` compatibility notice;
 * - "The model "…" is unknown. The max output tokens have been limited to …".
 *   The AI SDK's built-in model table does not know gateway-style ids such as
 *   `anthropic/claude-haiku-4.5` (the MCPJam rail's) or newer/custom ids, and
 *   neither `HostRunner`/`judgeScorer` nor `mcpjam test` exposes
 *   `maxOutputTokens` to override it.
 * - A model ignoring the temperature of the app's default client, which the
 *   file never set (`fileSetsTemperature: false`), as it does in the app.
 */
export function isUnactionableAiSdkWarning(
  warning: AiSdkWarning,
  { fileSetsTemperature = true }: AiSdkWarningFilterSettings = {}
): boolean {
  if (
    warning.type === "compatibility" &&
    warning.feature === "specificationVersion"
  ) {
    return true;
  }
  if (!fileSetsTemperature && warning.feature === "temperature") return true;
  const text = warning.message ?? warning.details;
  return (
    typeof text === "string" &&
    /is unknown\. The max output tokens have been limited to/.test(text)
  );
}

export function formatAiSdkWarningLine(
  warning: AiSdkWarning,
  context: { provider?: string; model?: string } = {}
): string {
  const text =
    warning.message ??
    (warning.feature
      ? `"${warning.feature}" is not supported${
          warning.details ? `: ${warning.details}` : ""
        }`
      : JSON.stringify(warning));
  return `Model warning (${context.provider ?? "provider"} / ${
    context.model ?? "model"
  }): ${text}`;
}

function defaultEmitWarningLine(line: string): void {
  if (
    typeof process !== "undefined" &&
    process.stderr &&
    typeof process.stderr.write === "function"
  ) {
    process.stderr.write(`${line}\n`);
  } else {
    console.warn(line);
  }
}

export type RouteAiSdkWarningsOptions = {
  quiet?: boolean;
  fileSetsTemperature?: boolean;
  write?: (line: string) => void;
};

/**
 * Route the AI SDK's warning log to stderr for the duration of a CLI run.
 *
 * Left alone it prints with `process.emitWarning`/`console.warn`; routing to
 * stderr keeps stdout clean for structured reports. Each distinct warning is
 * printed once; unactionable ones are dropped.
 */
export function routeAiSdkWarnings(
  options: RouteAiSdkWarningsOptions = {}
): () => void {
  const {
    quiet = false,
    fileSetsTemperature = true,
    write = defaultEmitWarningLine,
  } = options;
  const holder = globalThis as { AI_SDK_LOG_WARNINGS?: unknown };
  const previous = holder.AI_SDK_LOG_WARNINGS;
  const seen = new Set<string>();
  const handler = (log: AiSdkWarningLog) => {
    if (quiet) return;
    for (const warning of log.warnings ?? []) {
      if (isUnactionableAiSdkWarning(warning, { fileSetsTemperature })) {
        continue;
      }
      const line = formatAiSdkWarningLine(warning, log);
      if (seen.has(line)) continue;
      seen.add(line);
      write(line);
    }
  };
  holder.AI_SDK_LOG_WARNINGS = handler;
  return () => {
    if (holder.AI_SDK_LOG_WARNINGS === handler) {
      holder.AI_SDK_LOG_WARNINGS = previous;
    }
  };
}

let activeSdkCalls = 0;
let installedSdkHandler: ((log: AiSdkWarningLog) => void) | undefined;
const sdkSeenWarnings = new Set<string>();

function sdkWarningHandler(log: AiSdkWarningLog): void {
  for (const warning of log.warnings ?? []) {
    if (isUnactionableAiSdkWarning(warning)) continue;
    const line = formatAiSdkWarningLine(warning, log);
    if (sdkSeenWarnings.has(line)) continue;
    sdkSeenWarnings.add(line);
    defaultEmitWarningLine(line);
  }
}

/**
 * Run an SDK model call with filtered, deduplicated AI SDK warnings.
 *
 * Does nothing if `globalThis.AI_SDK_LOG_WARNINGS` is already set (`false`, a
 * developer's own logger, or the CLI's handler). Ref-counted across concurrent
 * calls and restores `undefined` only if the global still points to this
 * handler.
 */
export async function withFilteredAiSdkWarnings<T>(
  fn: () => Promise<T>
): Promise<T> {
  const holder = globalThis as { AI_SDK_LOG_WARNINGS?: unknown };
  const shouldManage =
    installedSdkHandler !== undefined ||
    holder.AI_SDK_LOG_WARNINGS === undefined;

  if (!shouldManage) {
    return fn();
  }

  if (activeSdkCalls === 0) {
    installedSdkHandler = sdkWarningHandler;
    holder.AI_SDK_LOG_WARNINGS = installedSdkHandler;
  }
  activeSdkCalls += 1;

  try {
    return await fn();
  } finally {
    activeSdkCalls -= 1;
    if (activeSdkCalls === 0) {
      const ours = installedSdkHandler;
      installedSdkHandler = undefined;
      if (ours !== undefined && holder.AI_SDK_LOG_WARNINGS === ours) {
        holder.AI_SDK_LOG_WARNINGS = undefined;
      }
    }
  }
}

/** Clear deduplication state between unit tests. */
export function resetSdkAiSdkWarningState(): void {
  sdkSeenWarnings.clear();
}

/**
 * The tools an operator names as safe for the protocol suite to call, kept
 * per server.
 *
 * Three checks can only observe something on a tool call: the logging check
 * needs a tool that emits logs (the log level filtering advice calls the same
 * tool, at the operator's log level, unless it has its own), the
 * undeclared-capability check needs one that asks for input, and the
 * output-schema check needs one whose result it can grade. The first two are
 * 2026-07-28 checks; the output-schema check also runs on 2025-06-18 and
 * 2025-11-25, which state the same rule. The SDK never picks a tool on its
 * own,
 * because nothing a server advertises says whether calling a tool charges a
 * card or deletes a row. Without one, those checks report could-not-run.
 *
 * The Tasks suite uses a default tool plus optional per-check overrides. On a
 * server that uses the Tasks extension no tool says it creates a task, so
 * without one those checks could not run either.
 *
 * Protocol defaults for saved servers live in Convex; their drafts stay in
 * session. The Tasks suite default and the advice's own log tool also persist
 * in browser storage. So does each Tasks check's own tool, unless this user
 * has the `conformance-new-checks` flag: then it is saved in Convex instead.
 */
import { useCallback, useRef, useState } from "react";
import {
  taskCheckUsesInput,
  MCP_LOG_LEVELS,
  isTasksToolCheck,
} from "@mcpjam/sdk/browser";
import { useNewChecksEnabled } from "@/components/conformance/conformance-catalogs";
import {
  isHiddenCheckId,
  shownTasksToolCheckIds,
} from "@/shared/conformance-new-checks";
import {
  PROBE_KEYS,
  type ConformanceProbe,
  type ConformanceProbeKey,
  type ConformanceProbes,
  type InsufficientScopeProbe,
} from "@/shared/conformance-settings";

// Which checks call which tool, and what a run sends, are shared with the
// hosted executor; this module adds the browser's own storage.
export {
  INPUT_REQUEST_KEYS_CHECK,
  LOGGING_CAPABILITY_CHECK,
  LOG_LEVEL_ADVICE,
  LOGS_CHECK,
  MISSING_NAME_HEADER_ERROR_CODE_CHECK,
  MISSING_NAME_HEADER_STATUS_CHECK,
  PARAM_HEADER_MISMATCH_REJECTED_CHECK,
  PROBE_CHECKS,
  PROBE_KEYS,
  SERVER_REQUESTS_CHECK,
  STREAM_NOTIFICATIONS_CHECK,
  TASK_ANSWERS_CHECK,
  logLevelOverrideApplies,
  probeInputStatus,
  promptSelectionInputStatus,
  probeKeyFor,
  probesAfterRun,
  probesApply,
  probesForRun,
  protocolProbesFor,
  protocolRunOptions,
  tasksProbeRuns,
  tasksRunOptions,
} from "@/shared/conformance-settings";
export type {
  ConformanceProbe,
  ConformanceProbeKey,
  ConformanceProbes,
  InsufficientScopeProbe,
};

const STORAGE_PREFIX = "mcpjam.conformance.probes.v1:";

function isProbe(
  value: unknown,
  allowEmptyTool = false,
): value is ConformanceProbe {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const probe = value as { toolName?: unknown; arguments?: unknown };
  return (
    typeof probe.toolName === "string" &&
    (allowEmptyTool || probe.toolName.trim() !== "") &&
    (probe.arguments === undefined ||
      (typeof probe.arguments === "object" &&
        probe.arguments !== null &&
        !Array.isArray(probe.arguments)))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A saved probe keeping only the extras its key can send: a valid `level` on
 * the log probe, an object `inputResponses` on the Tasks probe.
 */
function withOwnExtras(
  probe: ConformanceProbe,
  key: ConformanceProbeKey | "loggingCapabilityProbe",
): ConformanceProbe {
  const { level, inputResponses, ...rest } = probe;
  return {
    ...rest,
    ...(key === "logProbe" &&
    (MCP_LOG_LEVELS as readonly unknown[]).includes(level)
      ? { level }
      : {}),
    ...(key === "tasksProbe" && isRecord(inputResponses)
      ? { inputResponses }
      : {}),
  };
}

/** What was saved for `serverName`, dropping anything malformed. */
export function readStoredProbes(serverName: string): ConformanceProbes {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + serverName);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    // With `conformance-new-checks` these are read only: the next save moves
    // them to the server and this entry is written without them.
    const tasksOverrides: NonNullable<ConformanceProbes["tasksOverrides"]> = {};
    if (isRecord(parsed.tasksOverrides))
      for (const [id, value] of Object.entries(parsed.tasksOverrides)) {
        if (isTasksToolCheck(id) && isProbe(value, true))
          tasksOverrides[id] = withOwnExtras(value, "tasksProbe");
      }
    const logLevelOverride = isProbe(parsed.logLevelOverride, true)
      ? withOwnExtras(parsed.logLevelOverride, "logProbe")
      : undefined;
    const loggingCapabilityProbe = isProbe(
      parsed.loggingCapabilityProbe,
      true,
    )
      ? withOwnExtras(parsed.loggingCapabilityProbe, "loggingCapabilityProbe")
      : undefined;
    return {
      ...Object.fromEntries(
        (["tasksProbe"] as const).flatMap((key) => {
          const probe = parsed[key];
          return isProbe(probe) ? [[key, withOwnExtras(probe, key)]] : [];
        }),
      ),
      ...(Object.keys(tasksOverrides).length ? { tasksOverrides } : {}),
      ...(logLevelOverride ? { logLevelOverride } : {}),
      ...(loggingCapabilityProbe ? { loggingCapabilityProbe } : {}),
    } as ConformanceProbes;
  } catch {
    // Unreadable storage or a corrupt entry: as if nothing was chosen.
    return {};
  }
}

function writeStoredProbes(
  serverName: string,
  probes: ConformanceProbes,
  newChecks: boolean,
) {
  try {
    const key = STORAGE_PREFIX + serverName;
    // Saved with the server instead when the flag is on.
    const tasksOverrides = newChecks ? undefined : probes.tasksOverrides;
    if (
      PROBE_KEYS.every((name) => !probes[name]) &&
      !Object.keys(tasksOverrides ?? {}).length &&
      !probes.logLevelOverride &&
      !probes.loggingCapabilityProbe
    ) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(
        key,
        JSON.stringify({
          tasksProbe: probes.tasksProbe,
          tasksOverrides,
          logLevelOverride: probes.logLevelOverride,
          loggingCapabilityProbe: probes.loggingCapabilityProbe,
        }),
      );
    }
  } catch {
    // Unwritable storage: the choice still applies to this session's runs.
  }
}

/**
 * Every server's probes, for one page: the setup steps, Settings and the run
 * view read and write the same choice, so Run again uses what was just set.
 */
export function useConformanceProbeStore(): {
  probesFor: (serverName: string) => ConformanceProbes;
  setProbes: (serverName: string, probes: ConformanceProbes) => void;
} {
  // Maps, not objects: a server may be named `constructor` or `__proto__`.
  const [changed, setChanged] = useState<
    ReadonlyMap<string, ConformanceProbes>
  >(() => new Map());
  // Read from storage once per server: the tab asks on every render, and a
  // fresh object each time would also look like a change to its readers.
  const loaded = useRef(new Map<string, ConformanceProbes>());
  const newChecks = useNewChecksEnabled();
  const probesFor = useCallback(
    (serverName: string) => {
      const set = changed.get(serverName);
      if (set) return set;
      let stored = loaded.current.get(serverName);
      if (!stored) {
        stored = readStoredProbes(serverName);
        loaded.current.set(serverName, stored);
      }
      return stored;
    },
    [changed],
  );
  const setProbes = useCallback(
    (serverName: string, probes: ConformanceProbes) => {
      setChanged((prev) => new Map(prev).set(serverName, probes));
      writeStoredProbes(serverName, probes, newChecks);
    },
    [newChecks],
  );
  return { probesFor, setProbes };
}

/**
 * Only selected inputs can block Run, including a default used by at least one check.
 * A check behind `conformance-new-checks` counts only when `newChecks` is true.
 */
export function taskProbePartIsSelected(
  part: string,
  probes: ConformanceProbes,
  selected?: readonly string[],
  newChecks = false,
): boolean {
  if (part === "tasksProbe" || part === "tasksProbeAnswers") {
    return shownTasksToolCheckIds(newChecks).some(
      (id) =>
        (!selected || selected.includes(id)) &&
        !probes.tasksOverrides?.[id] &&
        (part === "tasksProbe" || taskCheckUsesInput(id)),
    );
  }
  const check = part.replace(/:answers$/, "");
  if (isHiddenCheckId(check, newChecks)) return false;
  return !isTasksToolCheck(check) || !selected || selected.includes(check);
}

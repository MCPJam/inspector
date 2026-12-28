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
 * in browser storage. Each Tasks check's own tool is saved with the server in
 * Convex. Older builds kept those picks in browser storage: they are still
 * read, and removed only once a save has moved them to Convex.
 */
import { useCallback, useRef, useState } from "react";
import {
  taskCheckUsesInput,
  MCP_LOG_LEVELS,
  MCP_TASKS_TOOL_CHECK_IDS,
  isTasksToolCheck,
} from "@mcpjam/sdk/browser";
import {
  decodeStoredEventsInput,
  encodeStoredEventsInput,
  type StoredEventsConformanceInput,
} from "@/shared/conformance-events-input";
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
  OWN_INPUT_PROBES,
  SERVER_REQUESTS_CHECK,
  STREAM_NOTIFICATIONS_CHECK,
  TASK_ANSWERS_CHECK,
  checkToolProbe,
  pickCheckTool,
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

/** A pick with an empty tool name, which older builds saved for "Not set". */
function isBlankPick(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.toolName === "string" &&
    value.toolName.trim() === ""
  );
}

function isProbe(value: unknown): value is ConformanceProbe {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const probe = value as { toolName?: unknown; arguments?: unknown };
  return (
    typeof probe.toolName === "string" &&
    probe.toolName.trim() !== "" &&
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
    // Picks an older build kept here. Read only, so the next save moves them
    // to Convex; `dropStoredTasksOverrides` removes them once it succeeds.
    const tasksOverrides: NonNullable<ConformanceProbes["tasksOverrides"]> = {};
    if (isRecord(parsed.tasksOverrides))
      for (const [id, value] of Object.entries(parsed.tasksOverrides)) {
        if (isTasksToolCheck(id) && isProbe(value))
          tasksOverrides[id] = withOwnExtras(value, "tasksProbe");
      }
    // The advice's own tool. `null` is "Not set", and so is a blank pick an
    // older build saved: either way the advice has no tool and must not fall
    // back to the shared log tool.
    const logLevelOverride = isProbe(parsed.logLevelOverride)
      ? withOwnExtras(parsed.logLevelOverride, "logProbe")
      : parsed.logLevelOverride === null || isBlankPick(parsed.logLevelOverride)
        ? null
        : undefined;
    const loggingCapabilityProbe = isProbe(parsed.loggingCapabilityProbe)
      ? withOwnExtras(parsed.loggingCapabilityProbe, "loggingCapabilityProbe")
      : undefined;
    const eventsInput = isRecord(parsed.eventsInput)
      ? decodeStoredEventsInput(
          parsed.eventsInput as StoredEventsConformanceInput,
          (text) => {
            try {
              const obj: unknown = JSON.parse(text);
              return isRecord(obj) ? obj : {};
            } catch {
              return {};
            }
          },
        )
      : undefined;
    return {
      ...Object.fromEntries(
        (["tasksProbe"] as const).flatMap((key) => {
          const probe = parsed[key];
          return isProbe(probe) ? [[key, withOwnExtras(probe, key)]] : [];
        }),
      ),
      ...(Object.keys(tasksOverrides).length ? { tasksOverrides } : {}),
      ...(logLevelOverride !== undefined ? { logLevelOverride } : {}),
      ...(loggingCapabilityProbe ? { loggingCapabilityProbe } : {}),
      ...(eventsInput && Object.keys(eventsInput).length > 0
        ? { eventsInput }
        : {}),
    } as ConformanceProbes;
  } catch {
    // Unreadable storage or a corrupt entry: as if nothing was chosen.
    return {};
  }
}

/** The Tasks picks an older build left in this entry, if it holds any. */
function oldStoredTasksOverrides(
  key: string,
): Record<string, unknown> | undefined {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return undefined;
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) &&
      isRecord(parsed.tasksOverrides) &&
      Object.keys(parsed.tasksOverrides).length > 0
      ? parsed.tasksOverrides
      : undefined;
  } catch {
    // A corrupt entry holds nothing to keep.
    return undefined;
  }
}

/**
 * Each Tasks check's own tool is saved with the server in Convex, so the
 * picks in `probes` are never written here. Picks an older build left here
 * stay until a save moves them to Convex (`dropStoredTasksOverrides`), so a
 * save that fails loses none.
 */
function writeStoredProbes(serverName: string, probes: ConformanceProbes) {
  try {
    const key = STORAGE_PREFIX + serverName;
    const tasksOverrides = oldStoredTasksOverrides(key);
    const encodedEventsInput = probes.eventsInput
      ? encodeStoredEventsInput(probes.eventsInput)
      : undefined;
    const hasEventsInput =
      encodedEventsInput !== undefined &&
      Object.keys(encodedEventsInput).length > 0;
    if (
      PROBE_KEYS.every((name) => !probes[name]) &&
      tasksOverrides === undefined &&
      probes.logLevelOverride === undefined &&
      !probes.loggingCapabilityProbe &&
      !hasEventsInput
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
          ...(hasEventsInput ? { eventsInput: encodedEventsInput } : {}),
        }),
      );
    }
  } catch {
    // Unwritable storage: the choice still applies to this session's runs.
  }
}

/**
 * Removes the Tasks picks an older build left for `serverName`, once a save
 * has moved them to Convex. The entry goes too when nothing else is left.
 * Returns false when storage could not be read or written: the picks then
 * stay and are read as before, which is harmless, since Convex holds them.
 */
export function dropStoredTasksOverrides(serverName: string): boolean {
  try {
    const key = STORAGE_PREFIX + serverName;
    const raw = window.localStorage.getItem(key);
    if (!raw) return true;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Object.hasOwn(parsed, "tasksOverrides")) return true;
    const { tasksOverrides: _moved, ...rest } = parsed;
    if (Object.keys(rest).length === 0) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(rest));
    return true;
  } catch {
    return false;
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
      writeStoredProbes(serverName, probes);
    },
    [],
  );
  return { probesFor, setProbes };
}

/** Only selected inputs can block Run, including a default used by at least one check. */
export function taskProbePartIsSelected(
  part: string,
  probes: ConformanceProbes,
  selected?: readonly string[],
): boolean {
  if (part === "tasksProbe" || part === "tasksProbeAnswers") {
    return MCP_TASKS_TOOL_CHECK_IDS.some(
      (id) =>
        (!selected || selected.includes(id)) &&
        !probes.tasksOverrides?.[id] &&
        (part === "tasksProbe" || taskCheckUsesInput(id)),
    );
  }
  const check = part.replace(/:answers$/, "");
  return !isTasksToolCheck(check) || !selected || selected.includes(check);
}

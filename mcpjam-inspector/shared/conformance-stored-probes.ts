import {
  decodeStoredPromptOverrides,
  encodeStoredPromptOverrides,
  type StoredPromptOverrides,
} from "./conformance-prompt-overrides";
import {
  PROBE_KEYS,
  type ConformanceProbe,
  type ConformanceProbes,
} from "./conformance-settings";

/**
 * A server's saved inputs as Convex holds them. JSON strings preserve
 * tool-defined keys that Convex object fields cannot hold.
 */
const STORED_PROBE_KEYS = [
  ...PROBE_KEYS,
  "loggingCapabilityProbe",
  "streamNotificationsProbe",
  "serverRequestsProbe",
  "inputRequestKeysProbe",
  "missingNameHeaderErrorCodeProbe",
  "missingNameHeaderStatusProbe",
  "paramHeaderMismatchRejectedProbe",
  "insufficientScopeProbe",
  "uiToolResultProbe",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type StoredConformanceProbe = Omit<
  ConformanceProbe,
  "arguments" | "inputResponses"
> & {
  arguments?: string;
  inputResponses?: string;
  scope?: string;
};
/** Each Tasks check's own tool and input answers, keyed by check id. */
export type StoredTasksOverrides = Record<
  string,
  Pick<StoredConformanceProbe, "toolName" | "arguments" | "inputResponses">
>;
export type StoredConformanceProbes = Partial<
  Record<
    Exclude<keyof ConformanceProbes, "promptOverrides" | "tasksOverrides">,
    StoredConformanceProbe
  >
> & {
  promptOverrides?: StoredPromptOverrides;
  tasksOverrides?: StoredTasksOverrides;
};

/**
 * JSON strings preserve tool-defined keys that Convex object fields cannot hold.
 * `tasksOverrides` is sent only when the inputs have it. A save without it
 * leaves the map the backend has saved alone; `{}` clears that map.
 */
export function encodeStoredProbes(
  inputs: ConformanceProbes,
): StoredConformanceProbes {
  const stored: StoredConformanceProbes = {};
  for (const key of STORED_PROBE_KEYS) {
    const probe = inputs[key];
    if (!probe) continue;
    // The backend refuses a blank tool: a scope typed alone stays unsaved,
    // and so do the S128 and S124 checks' own fields left on "Not set".
    if (
      (key === "insufficientScopeProbe" ||
        key === "uiToolResultProbe" ||
        key === "missingNameHeaderErrorCodeProbe" ||
        key === "paramHeaderMismatchRejectedProbe") &&
      !probe.toolName.trim()
    )
      continue;
    const { arguments: args, inputResponses, ...fields } = probe;
    stored[key] = {
      ...fields,
      ...(args !== undefined ? { arguments: JSON.stringify(args) } : {}),
      ...(inputResponses !== undefined
        ? { inputResponses: JSON.stringify(inputResponses) }
        : {}),
    };
  }
  // Always sent, so a save with no picks clears the stored ones.
  stored.promptOverrides = encodeStoredPromptOverrides(inputs.promptOverrides);
  // No picks field: none were loaded or changed, so the backend keeps its map.
  if (inputs.tasksOverrides === undefined) return stored;
  stored.tasksOverrides = {};
  for (const [checkId, probe] of Object.entries(inputs.tasksOverrides)) {
    // The backend refuses a blank tool: a check with no tool chosen yet is
    // not saved, and reads as "Use suite default" next time.
    if (!probe?.toolName.trim()) continue;
    stored.tasksOverrides[checkId] = {
      toolName: probe.toolName,
      ...(probe.arguments !== undefined
        ? { arguments: JSON.stringify(probe.arguments) }
        : {}),
      ...(probe.inputResponses !== undefined
        ? { inputResponses: JSON.stringify(probe.inputResponses) }
        : {}),
    };
  }
  return stored;
}
/**
 * A saved `tasksOverrides` map is kept even when empty: `{}` means the picks
 * were cleared, so picks an older build left in this browser must not come
 * back. No field means none were ever saved.
 */
export function decodeStoredProbes(
  stored: StoredConformanceProbes = {},
): ConformanceProbes | Error {
  const inputs: ConformanceProbes = {};
  const parseObject = (text: string): Record<string, unknown> => {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value)) throw new Error();
    return value;
  };
  try {
    for (const key of STORED_PROBE_KEYS) {
      const probe = stored[key];
      if (!probe) continue;
      const { arguments: args, inputResponses, ...fields } = probe;
      inputs[key] = {
        ...fields,
        ...(args !== undefined ? { arguments: parseObject(args) } : {}),
        ...(inputResponses !== undefined
          ? { inputResponses: parseObject(inputResponses) }
          : {}),
      };
    }
    const promptOverrides = decodeStoredPromptOverrides(
      stored.promptOverrides,
      parseObject,
    );
    if (Object.keys(promptOverrides).length > 0)
      inputs.promptOverrides = promptOverrides;
    // A check id this build does not know is kept, so saving does not erase it.
    const tasksOverrides: Record<string, ConformanceProbe> = {};
    for (const [checkId, probe] of Object.entries(
      stored.tasksOverrides ?? {},
    )) {
      tasksOverrides[checkId] = {
        toolName: probe.toolName,
        ...(probe.arguments !== undefined
          ? { arguments: parseObject(probe.arguments) }
          : {}),
        ...(probe.inputResponses !== undefined
          ? { inputResponses: parseObject(probe.inputResponses) }
          : {}),
      };
    }
    if (stored.tasksOverrides !== undefined)
      inputs.tasksOverrides =
        tasksOverrides as ConformanceProbes["tasksOverrides"];
    return inputs;
  } catch {
    // Report a failed read without exposing input contents or using partial inputs.
    return new Error("Could not load your saved inputs. Try again.");
  }
}

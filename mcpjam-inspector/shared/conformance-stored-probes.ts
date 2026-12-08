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
  "missingNameHeaderErrorCodeProbe",
  "insufficientScopeProbe",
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
export type StoredConformanceProbes = Partial<
  Record<
    Exclude<keyof ConformanceProbes, "promptOverrides">,
    StoredConformanceProbe
  >
> & { promptOverrides?: StoredPromptOverrides };

// JSON strings preserve tool-defined keys that Convex object fields cannot hold.
export function encodeStoredProbes(
  inputs: ConformanceProbes,
): StoredConformanceProbes {
  const stored: StoredConformanceProbes = {};
  for (const key of STORED_PROBE_KEYS) {
    const probe = inputs[key];
    if (!probe) continue;
    // The backend refuses a blank tool: a scope typed alone stays unsaved,
    // and so does the S128 check's own field left on "Not set".
    if (
      (key === "insufficientScopeProbe" ||
        key === "missingNameHeaderErrorCodeProbe") &&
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
  return stored;
}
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
    return inputs;
  } catch {
    // Report a failed read without exposing input contents or using partial inputs.
    return new Error("Could not load your saved inputs. Try again.");
  }
}

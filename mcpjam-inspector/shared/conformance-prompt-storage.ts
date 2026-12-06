import type { ConformanceProbe, ConformanceProbes } from "./conformance-settings";
import { encodeStoredProbes } from "./conformance-settings";
import type {
  ConformancePromptOverride,
  ConvexPromptArgumentEntry,
} from "./conformance-prompt-overrides";

export type StoredConformanceProbe = Omit<
  ConformanceProbe,
  "arguments" | "inputResponses"
> & {
  arguments?: string;
  inputResponses?: string;
  scope?: string;
};

export type StoredConformanceProbes = Partial<
  Record<Exclude<keyof ConformanceProbes, "promptOverrides">, StoredConformanceProbe>
> & {
  promptOverrides?: Partial<
    Record<
      string,
      Omit<ConformancePromptOverride, "arguments"> & {
        arguments?: Record<string, string> | ConvexPromptArgumentEntry[];
      }
    >
  >;
};

export function encodeConvexStoredProbes(
  inputs: ConformanceProbes,
): StoredConformanceProbes {
  const stored = encodeStoredProbes(inputs);
  const promptOverrides = Object.entries(inputs.promptOverrides ?? {}).filter(
    (entry): entry is [string, ConformancePromptOverride] =>
      entry[1] !== undefined,
  );
  stored.promptOverrides = Object.fromEntries(
    promptOverrides.map(([checkId, override]) => [
      checkId,
      {
        ...override,
        ...(override.arguments !== undefined
          ? {
              arguments: Object.entries(override.arguments).map(
                ([key, value]) => ({ key, value }),
              ),
            }
          : {}),
      },
    ]),
  );
  return stored;
}

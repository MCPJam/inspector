import { visibleMcpCheckIds, type MCPCheckId } from "@mcpjam/sdk/browser";

/** The prompt one check renders, with its arguments. */
export interface ConformancePromptOverride {
  promptName: string;
  arguments?: Record<string, string>;
}

/** Each prompt check's pick, keyed by check id. */
export type ConformancePromptOverrides = Partial<
  Record<string, ConformancePromptOverride>
>;

/**
 * How Convex holds the picks. Arguments are a JSON string, the same as tool
 * probes, so any argument name (`__proto__`, `$locale`) survives.
 */
export type StoredPromptOverrides = Partial<
  Record<string, { promptName: string; arguments?: string }>
>;

/** The checks that take their own prompt pick. */
const PROMPT_OVERRIDE_CHECK_IDS = [
  "prompt-embedded-resource-uri-valid",
  "prompt-embedded-resource-mime-type",
  "prompt-embedded-resource-text-or-blob",
  "prompt-image-data-base64",
  "prompt-audio-data-base64",
  "prompt-image-mime-type-valid",
  "prompt-audio-mime-type-valid",
] as const satisfies readonly MCPCheckId[];

export function isPromptOverrideCheck(
  checkId: string,
): checkId is (typeof PROMPT_OVERRIDE_CHECK_IDS)[number] {
  return PROMPT_OVERRIDE_CHECK_IDS.some((id) => id === checkId);
}

export function promptSelectionInputStatus(
  hasSelection: boolean,
  promptsCapability: unknown,
): "missing" | undefined {
  return !hasSelection && promptsCapability !== undefined
    ? "missing"
    : undefined;
}

function hasPromptName(
  override: ConformancePromptOverride | undefined,
): override is ConformancePromptOverride {
  return Boolean(override?.promptName.trim());
}

/**
 * The picks a run sends: known checks in this run with a non-blank prompt
 * name. The run route refuses a blank name, which would stop every check.
 * A pick for a check behind `conformance-new-checks` is sent only when
 * `newChecks` is true.
 */
export function promptOverridesForRun(
  overrides: ConformancePromptOverrides | undefined,
  checkIds?: readonly MCPCheckId[],
  newChecks = false,
): ConformancePromptOverrides {
  const known: readonly string[] = visibleMcpCheckIds(newChecks);
  return Object.fromEntries(
    Object.entries(overrides ?? {}).filter(
      ([id, override]) =>
        known.includes(id) &&
        (!checkIds || checkIds.includes(id as MCPCheckId)) &&
        hasPromptName(override),
    ),
  );
}

/** After a run, keep each check's draft pick only if that check ran. */
export function mergePromptOverridesAfterRun(
  saved: ConformancePromptOverrides | undefined,
  draft: ConformancePromptOverrides | undefined,
  shouldUpdate: (checkId: MCPCheckId) => boolean,
): ConformancePromptOverrides {
  const overrides = { ...(saved ?? {}) };
  for (const checkId of PROMPT_OVERRIDE_CHECK_IDS) {
    if (!shouldUpdate(checkId)) continue;
    const override = draft?.[checkId];
    if (override) overrides[checkId] = override;
    else delete overrides[checkId];
  }
  return overrides;
}

export function encodeStoredPromptOverrides(
  overrides: ConformancePromptOverrides | undefined,
): StoredPromptOverrides {
  return Object.fromEntries(
    Object.entries(overrides ?? {}).flatMap(([checkId, override]) =>
      hasPromptName(override)
        ? [
            [
              checkId,
              {
                promptName: override.promptName,
                ...(override.arguments !== undefined
                  ? { arguments: JSON.stringify(override.arguments) }
                  : {}),
              },
            ],
          ]
        : [],
    ),
  );
}

/** Throws on a malformed pick, so the caller reports a failed read. */
export function decodeStoredPromptOverrides(
  stored: StoredPromptOverrides | undefined,
  parseObject: (text: string) => Record<string, unknown>,
): ConformancePromptOverrides {
  return Object.fromEntries(
    Object.entries(stored ?? {}).flatMap(([checkId, raw]) => {
      if (!raw) return [];
      if (typeof raw.promptName !== "string" || !raw.promptName.trim())
        throw new Error();
      if (raw.arguments === undefined)
        return [[checkId, { promptName: raw.promptName }]];
      const args = parseObject(raw.arguments);
      if (!Object.values(args).every((value) => typeof value === "string"))
        throw new Error();
      return [
        [
          checkId,
          {
            promptName: raw.promptName,
            arguments: args as Record<string, string>,
          },
        ],
      ];
    }),
  );
}

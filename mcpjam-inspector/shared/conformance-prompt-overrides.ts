import { MCP_CHECK_IDS, type MCPCheckId } from "@mcpjam/sdk/browser";

export interface ConformancePromptOverride {
  promptName: string;
  arguments?: Record<string, string>;
}

export type ConformancePromptOverrides = Partial<
  Record<string, ConformancePromptOverride>
>;

const PROMPT_OVERRIDE_CHECK_IDS = [
  "prompt-image-data-base64",
] as const satisfies readonly MCPCheckId[];

export function promptSelectionInputStatus(
  hasSelection: boolean,
  promptsCapability: unknown,
): "missing" | undefined {
  return !hasSelection && promptsCapability !== undefined ? "missing" : undefined;
}

export function promptOverridesForRun(
  overrides: ConformancePromptOverrides | undefined,
  checkIds?: readonly MCPCheckId[],
): ConformancePromptOverrides {
  return Object.fromEntries(
    Object.entries(overrides ?? {}).filter(
      ([id]) =>
        MCP_CHECK_IDS.includes(id as MCPCheckId) &&
        (!checkIds || checkIds.includes(id as MCPCheckId)),
    ),
  );
}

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

export function decodePromptOverrides(value: unknown): ConformancePromptOverrides {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new Error();
  const overrides: ConformancePromptOverrides = {};
  for (const [id, raw] of Object.entries(value)) {
    if (!id.trim()) continue;
    if (!isRecord(raw) || typeof raw.promptName !== "string" || !raw.promptName.trim())
      throw new Error();
    const args = raw.arguments;
    if (
      args !== undefined &&
      (!isRecord(args) || Object.values(args).some((item) => typeof item !== "string"))
    )
      throw new Error();
    overrides[id] = {
      promptName: raw.promptName.trim(),
      ...(args ? { arguments: args as Record<string, string> } : {}),
    };
  }
  return overrides;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

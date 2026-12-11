import { validateTaskOverrides } from "@mcpjam/sdk";
import { MCP_LOG_LEVELS, type MCPConformanceConfig } from "@mcpjam/sdk";
import { z } from "zod";

const promptArgumentsSchema = z
  .custom<Record<string, string>>(
    (value) =>
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.values(value).every((argument) => typeof argument === "string"),
  )
  .transform((value) => Object.fromEntries(Object.entries(value)));

/**
 * A tool an operator names as safe for the protocol suite to call. Some
 * checks can only observe something on a tool call: one that
 * emits logs (`loggingCapabilityProbe` for S005, `streamNotificationsProbe`
 * for S494 and `logProbe` for the log level filtering advice; older callers
 * can still use `logProbe` for S005 and S494),
 * one that asks for input (`inputRequiredProbe`), one whose result the
 * output-schema check grades (`toolCallProbe`, sent to the SDK as
 * `fixtures.toolCalls`), and one that reports progress (`progressProbe`, for
 * S304). S128 sends one tool call with no `Mcp-Name` header
 * (`missingNameHeaderErrorCodeProbe`, else `toolCallProbe`). The SDK never
 * picks a tool on its own. Both routes accept the same shape.
 */
const conformanceProbeSchema = z
  .object({
    toolName: z.string().trim().min(1).max(256),
    arguments: z
      .record(z.string(), z.unknown())
      .optional()
      .refine(
        (value) =>
          value === undefined || JSON.stringify(value).length <= 10_000,
        "Probe arguments must serialize to at most 10,000 characters",
      ),
  })
  .strict();

/** The log probe also names the level the log level filtering advice asks for. */
const conformanceLogProbeSchema = conformanceProbeSchema
  .extend({ level: z.enum(MCP_LOG_LEVELS).optional() })
  .strict();

/**
 * The OAuth suite's `oauth_insufficient_scope_403` check: the tool to call and
 * the scope to leave out of the token. Either may be missing, and then the
 * check is skipped as not applicable. Both routes accept the same shape.
 */
export const oauthInsufficientScopeProbeSchema = z
  .object({
    toolName: z.string().trim().max(256).optional(),
    scope: z.string().trim().max(256).optional(),
    arguments: conformanceProbeSchema.shape.arguments,
  })
  .strict();

export const conformanceProbeFields = {
  promptOverrides: z
    .record(
      z.string().min(1),
      z
        .object({
          promptName: z.string().min(1).refine((name) => name.trim().length > 0),
          arguments: promptArgumentsSchema.optional(),
        })
        .strict(),
    )
    .optional(),
  logProbe: conformanceLogProbeSchema.optional(),
  /** S005's tool; absent ⇒ the SDK falls back to `logProbe`. */
  loggingCapabilityProbe: conformanceProbeSchema.optional(),
  /** S494's tool; absent ⇒ the SDK falls back to `logProbe`. */
  streamNotificationsProbe: conformanceProbeSchema.optional(),
  /** S128's tool; absent ⇒ the SDK falls back to `toolCallProbe`. */
  missingNameHeaderErrorCodeProbe: conformanceProbeSchema.optional(),
  /** S129's tool; absent ⇒ the SDK falls back to `toolCallProbe`. */
  missingNameHeaderStatusProbe: conformanceProbeSchema.optional(),
  /** S124's tool; absent ⇒ the SDK falls back to `toolCallProbe`. */
  paramHeaderMismatchRejectedProbe: conformanceProbeSchema.optional(),
  /** The log level filtering advice's own tool; absent ⇒ it uses `logProbe`. */
  logLevelFilteringProbe: conformanceLogProbeSchema.optional(),
  inputRequiredProbe: conformanceProbeSchema.optional(),
  /** S501's tool; absent ⇒ the SDK falls back to `inputRequiredProbe`. */
  serverRequestsProbe: conformanceProbeSchema.optional(),
  /** S500's tool; absent ⇒ the SDK falls back to `inputRequiredProbe`. */
  inputRequestKeysProbe: conformanceProbeSchema.optional(),
  toolCallProbe: conformanceProbeSchema.optional(),
  absentParamHeaderProbe: conformanceProbeSchema.optional(),
  progressProbe: conformanceProbeSchema.optional(),
};

/**
 * Answers the Tasks suite sends with `tasks/update` when its task asks for
 * input, keyed by `inputRequests` key. Opt-in: what a task asks is
 * server-defined, so without them the update acknowledgement check is not
 * applicable. Both routes accept the same shape.
 */
export const conformanceInputResponsesSchema = z
  .record(z.string(), z.unknown())
  .optional()
  .refine(
    (value) => value === undefined || JSON.stringify(value).length <= 10_000,
    "Input responses must serialize to at most 10,000 characters",
  );

export type ConformanceProbes = Pick<
  MCPConformanceConfig,
  | "logProbe"
  | "loggingCapabilityProbe"
  | "streamNotificationsProbe"
  | "missingNameHeaderErrorCodeProbe"
  | "missingNameHeaderStatusProbe"
  | "paramHeaderMismatchRejectedProbe"
  | "logLevelFilteringProbe"
  | "inputRequiredProbe"
  | "serverRequestsProbe"
  | "absentParamHeaderProbe"
  | "progressProbe"
  | "inputRequestKeysProbe"
  | "promptOverrides"
> & {
  toolCallProbe?: MCPConformanceConfig["inputRequiredProbe"];
};

export const conformanceTaskOverridesSchema = z
  .unknown()
  .optional()
  .transform((value, ctx) => {
    if (value === undefined) return undefined;
    try {
      return validateTaskOverrides(value);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message:
          error instanceof Error ? error.message : "Invalid task overrides",
      });
      return z.NEVER;
    }
  });

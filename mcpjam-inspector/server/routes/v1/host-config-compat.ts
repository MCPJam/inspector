/**
 * `x-mcpjam-host-config-features` — which host-config keys a `/v1` caller
 * understands.
 *
 * Released SDKs canonicalize a fetched client's config with their own
 * canonicalizer (`EvalSuite.runWithClient`), and it rejects a key it doesn't
 * know inside `modelVisibleMcpToolResults`. `structuredContent` (KES-1007) is
 * such a key, so a caller that doesn't list the feature gets the config
 * without it and keeps the projection it had before the key existed. SDKs
 * from this release on send the header with every request.
 */

import type { Context } from "hono";

export const HOST_CONFIG_FEATURES_HEADER = "x-mcpjam-host-config-features";
export const MODEL_VISIBLE_STRUCTURED_CONTENT_FEATURE =
  "model-visible-structured-content";
const DIRECT_CALL_FEATURE = "model-visible-direct-call";

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Whether the caller listed the feature in the header (comma-separated). */
export function acceptsModelVisibleStructuredContent(c: Context): boolean {
  return accepts(c, MODEL_VISIBLE_STRUCTURED_CONTENT_FEATURE);
}

function accepts(c: Context, feature: string): boolean {
  const raw = c.req.header(HOST_CONFIG_FEATURES_HEADER);
  if (!raw) return false;
  return raw
    .split(",")
    .map((feature) => feature.trim())
    .includes(feature);
}

/** The config without `modelVisibleMcpToolResults.structuredContent`. */
export function withoutModelVisibleStructuredContent(
  config: Record<string, unknown>,
): Record<string, unknown> {
  return withoutPolicyField(config, "structuredContent");
}

function withoutPolicyField(
  config: Record<string, unknown>,
  key: string,
): Record<string, unknown> {
  const policy = config.modelVisibleMcpToolResults;
  if (!isRecord(policy) || !(key in policy)) return config;
  const { [key]: _rule, ...rest } = policy;
  const { modelVisibleMcpToolResults: _policy, ...others } = config;
  return Object.keys(rest).length > 0
    ? { ...others, modelVisibleMcpToolResults: rest }
    : others;
}

/** The stored config as this caller can read it. */
export function hostConfigForCaller(
  c: Context,
  config: Record<string, unknown>,
): Record<string, unknown> {
  c.header("Vary", HOST_CONFIG_FEATURES_HEADER, { append: true });
  const visible = acceptsModelVisibleStructuredContent(c)
    ? config
    : withoutModelVisibleStructuredContent(config);
  return accepts(c, DIRECT_CALL_FEATURE) ? visible : withoutPolicyField(visible, "directCall");
}

/** Carry a rule across a write when this client could not have read it. */
export function keepHiddenToolResultRules<T extends Record<string, unknown>>(
  c: Context,
  current: Record<string, unknown>,
  next: T,
): T {
  const stored = current.modelVisibleMcpToolResults;
  if (!isRecord(stored)) return next;
  const incoming = next.modelVisibleMcpToolResults;
  if (incoming === null) return next;
  const policy = isRecord(incoming) ? incoming : {};
  const hidden = {
    ...(!acceptsModelVisibleStructuredContent(c) &&
      stored.structuredContent !== undefined && !("structuredContent" in policy)
      ? { structuredContent: stored.structuredContent }
      : {}),
    ...(!accepts(c, DIRECT_CALL_FEATURE) && stored.directCall !== undefined &&
      !("directCall" in policy)
      ? { directCall: stored.directCall }
      : {}),
  };
  return Object.keys(hidden).length
    ? { ...next, modelVisibleMcpToolResults: { ...policy, ...hidden } }
    : next;
}

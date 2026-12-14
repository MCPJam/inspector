/**
 * The search-grounding fields a generation response may carry, validated
 * before they reach a caller. The backend adds them only for a request that
 * sent `searchDocs: true`; anything malformed is dropped, never repaired.
 *
 * A source is kept as `{ url }` and nothing else. The backend copies no page
 * title, and this keeps it that way even if one arrives: a title is text the
 * page's author wrote, and drafts are saved as goals agents read back.
 */

/** The goal-field limit (KES-1220): a longer URL is refused on save. */
const SOURCE_URL_MAX_CHARS = 2_048;
const MAX_SOURCES = 5;

export interface SwarmDraftSource {
  url: string;
}

export interface SwarmGenerationEvidence {
  mode: "docs_search" | "tool_list";
  product?: string;
  reason?: string;
  toolList?: { tools: number; detail: string };
}

function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > SOURCE_URL_MAX_CHARS)
    return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:";
  } catch {
    // Not a URL: the source is dropped.
    return false;
  }
}

/** `{url}` per valid source, at most five; undefined when none survive. */
export function sanitizeDraftSources(
  raw: unknown,
): SwarmDraftSource[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const sources = raw
    .map((entry) =>
      entry && typeof entry === "object"
        ? (entry as Record<string, unknown>).url
        : undefined,
    )
    .filter(isHttpUrl)
    .slice(0, MAX_SOURCES)
    .map((url) => ({ url }));
  return sources.length > 0 ? sources : undefined;
}

/** The draft's `sources` and `possibleGap`, when present and well formed. */
export function draftGroundingFields(draft: {
  sources?: unknown;
  possibleGap?: unknown;
}): {
  sources?: SwarmDraftSource[];
  possibleGap?: true;
} {
  const sources = sanitizeDraftSources(draft.sources);
  return {
    ...(sources ? { sources } : {}),
    // A gap flag means "a cited page shows this"; without a source it is dropped.
    ...(sources && draft.possibleGap === true
      ? { possibleGap: true as const }
      : {}),
  };
}

function shortString(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= max
    ? value
    : undefined;
}

/** The response's evidence label, or undefined when absent or malformed. */
export function parseGenerationEvidence(
  raw: unknown,
): SwarmGenerationEvidence | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const g = raw as Record<string, unknown>;
  if (g.mode !== "docs_search" && g.mode !== "tool_list") return undefined;
  const product = shortString(g.product, 80);
  const reason = shortString(g.reason, 64);
  const toolList =
    g.toolList && typeof g.toolList === "object"
      ? (g.toolList as Record<string, unknown>)
      : undefined;
  const tools = toolList?.tools;
  const detail = shortString(toolList?.detail, 64);
  return {
    mode: g.mode,
    ...(product ? { product } : {}),
    ...(reason ? { reason } : {}),
    ...(typeof tools === "number" &&
    Number.isInteger(tools) &&
    tools >= 0 &&
    detail
      ? { toolList: { tools, detail } }
      : {}),
  };
}

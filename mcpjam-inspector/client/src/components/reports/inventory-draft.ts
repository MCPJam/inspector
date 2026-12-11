/**
 * Checkpoint 1's edits before approval, as a reducer. The backend lists one
 * feature per surface; the editor shows one row per feature name with a box
 * for each surface, and approval turns each row back into one feature per
 * ticked surface. Edits stay on the page until approval, so the rail's
 * approve button and the editor read the same state.
 */
import type {
  InventoryInputFeature,
  ReportFeature,
  ReportFeatureSource,
  ReportSource,
  ReportSurface,
  ReportView,
} from "./report-api";

export type FeatureDecision = "keep" | "remove";

const SURFACE_ORDER: readonly ReportSurface[] = ["ui", "api", "mcp"];

/** The most sources one feature carries, as the backend accepts them. */
const MAX_SOURCES = 10;

/** One feature name, the surfaces it is on, and the pages that describe it. */
export type InventoryRow = {
  key: string;
  name: string;
  description: string | null;
  surfaces: ReportSurface[];
  /** The id the search gave the feature on each surface, kept on approval. */
  ids: Partial<Record<ReportSurface, string>>;
  sources: ReportFeatureSource[];
  addedByHand?: boolean;
  /** Only pages the search didn't read describe it, so a person keeps or removes it. */
  needsDecision?: boolean;
};

/** Groups one-feature-per-surface into one row per feature name. */
export function inventoryRows(
  features: readonly ReportFeature[],
  sources: readonly ReportSource[] = [],
): InventoryRow[] {
  const statusById = new Map(
    sources.map((source) => [source.sourceId, source.status]),
  );
  const rows = new Map<string, InventoryRow>();
  for (const feature of features) {
    const name = feature.name.trim();
    const existing = rows.get(name.toLowerCase());
    const row: InventoryRow = existing ?? {
      key: feature.id,
      name,
      description: feature.description,
      surfaces: [],
      ids: {},
      sources: [],
    };
    if (!existing) rows.set(name.toLowerCase(), row);
    if (!row.surfaces.includes(feature.surface))
      row.surfaces.push(feature.surface);
    row.ids[feature.surface] ??= feature.id;
    row.description ??= feature.description;
    for (const source of feature.sources) {
      if (!row.sources.some((other) => other.url === source.url))
        row.sources.push(source);
    }
  }
  return [...rows.values()].map((row) => ({
    ...row,
    surfaces: SURFACE_ORDER.filter((surface) => row.surfaces.includes(surface)),
    needsDecision:
      row.sources.length > 0 &&
      row.sources.every((source) => {
        const status = source.sourceId
          ? statusById.get(source.sourceId)
          : undefined;
        return status !== undefined && status !== "read";
      }),
  }));
}

export type InventoryDraft = {
  rows: InventoryRow[];
  /** Keys removed from the list; Undo brings them back. */
  removed: string[];
  /** Answers for features only unread pages describe. */
  decisions: Record<string, FeatureDecision>;
};

export type InventoryAction =
  | { type: "toggle_surface"; key: string; surface: ReportSurface }
  | { type: "remove"; key: string }
  | { type: "restore"; key: string }
  | { type: "decide"; key: string; value: FeatureDecision | undefined }
  | { type: "add"; name: string; sourceUrl: string };

export function initialInventoryDraft(
  report: Pick<ReportView, "inventory" | "sources" | "planning">,
): InventoryDraft {
  const saved = report.planning?.step === "inventory_review" ? report.planning.inventory : undefined;
  const features = saved?.features.map((feature, index) => ({
    ...feature,
    id: feature.id ?? `hand-${index + 1}`,
    description: feature.description ?? null,
    sources: feature.sources.map((source) => ({ ...source, title: source.title ?? null, sourceId: source.sourceId ?? null })),
  })) ?? report.inventory?.features ?? [];
  const rows = inventoryRows(features, report.sources);
  return {
    rows,
    removed: [],
    decisions: saved ? Object.fromEntries(rows.filter((row) => row.needsDecision).map((row) => [row.key, "keep"])) : {},
  };
}

export function inventoryReducer(
  draft: InventoryDraft,
  action: InventoryAction,
): InventoryDraft {
  switch (action.type) {
    case "toggle_surface":
      return {
        ...draft,
        rows: draft.rows.map((row) =>
          row.key !== action.key
            ? row
            : {
                ...row,
                surfaces: row.surfaces.includes(action.surface)
                  ? row.surfaces.filter((surface) => surface !== action.surface)
                  : SURFACE_ORDER.filter(
                      (surface) =>
                        surface === action.surface ||
                        row.surfaces.includes(surface),
                    ),
              },
        ),
      };
    case "remove":
      return draft.removed.includes(action.key)
        ? draft
        : { ...draft, removed: [...draft.removed, action.key] };
    case "restore":
      return {
        ...draft,
        removed: draft.removed.filter((key) => key !== action.key),
      };
    case "decide": {
      const decisions = { ...draft.decisions };
      if (action.value) decisions[action.key] = action.value;
      else delete decisions[action.key];
      return { ...draft, decisions };
    }
    case "add": {
      let n = 1;
      while (draft.rows.some((row) => row.key === `hand-${n}`)) n += 1;
      const row: InventoryRow = {
        key: `hand-${n}`,
        name: action.name,
        description: null,
        surfaces: [],
        ids: {},
        sources: [{ url: action.sourceUrl, title: null, sourceId: null }],
        addedByHand: true,
      };
      return { ...draft, rows: [...draft.rows, row] };
    }
  }
}

export type InventorySummary = {
  /** Features only unread pages describe, which need a decision. */
  flagged: InventoryRow[];
  /** The rest, in the editable list (removed ones included, marked). */
  listed: InventoryRow[];
  /** What approval keeps. */
  kept: InventoryRow[];
  /** Flagged features still waiting for an answer. */
  pending: number;
  /** Kept features with no surface ticked; approval needs one each. */
  noSurface: InventoryRow[];
  onMcp: number;
};

export function summarizeInventory(draft: InventoryDraft): InventorySummary {
  const flagged = draft.rows.filter((row) => row.needsDecision);
  const kept = draft.rows.filter((row) =>
    row.needsDecision
      ? draft.decisions[row.key] === "keep"
      : !draft.removed.includes(row.key),
  );
  return {
    flagged,
    listed: draft.rows.filter((row) => !row.needsDecision),
    kept,
    pending: flagged.filter((row) => draft.decisions[row.key] === undefined)
      .length,
    noSurface: kept.filter((row) => row.surfaces.length === 0),
    onMcp: kept.filter((row) => row.surfaces.includes("mcp")).length,
  };
}

/** What stands between the person and approval, first thing first. */
export function inventoryBlocker(
  summary: InventorySummary,
): string | undefined {
  if (summary.pending > 0) {
    return `Keep or remove ${summary.pending === 1 ? "1 feature" : `${summary.pending} features`} first.`;
  }
  if (summary.kept.length === 0) return "Add at least one feature first.";
  const [first, ...others] = summary.noSurface;
  if (!first) return undefined;
  return others.length === 0
    ? `Choose where ${first.name} is: UI, API or MCP.`
    : `Choose where ${summary.noSurface.length} features are: UI, API or MCP.`;
}

/** The inventory checkpoint 1 approves: one feature per ticked surface. */
export function inventoryInput(draft: InventoryDraft): InventoryInputFeature[] {
  return summarizeInventory(draft).kept.flatMap((row) =>
    row.surfaces.map((surface) => {
      const id = row.ids[surface];
      return {
        ...(id ? { id } : {}),
        name: row.name,
        surface,
        ...(row.description ? { description: row.description } : {}),
        sources: row.sources.slice(0, MAX_SOURCES).map((source) => ({
          url: source.url,
          ...(source.title ? { title: source.title } : {}),
          ...(source.sourceId ? { sourceId: source.sourceId } : {}),
        })),
      };
    }),
  );
}

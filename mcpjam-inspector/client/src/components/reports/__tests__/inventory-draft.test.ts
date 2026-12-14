/** Checkpoint 1's edits: rows by feature name, decisions, blockers and the approved inventory. */
import { describe, expect, it } from "vitest";
import {
  initialInventoryDraft,
  inventoryBlocker,
  inventoryInput,
  inventoryReducer,
  inventoryRows,
  summarizeInventory,
  type InventoryAction,
  type InventoryDraft,
} from "../inventory-draft";
import { FEATURES, SOURCES, at } from "./report-fixtures";

const apply = (draft: InventoryDraft, ...actions: InventoryAction[]) =>
  actions.reduce(inventoryReducer, draft);

describe("inventoryRows", () => {
  it("shows one row per feature name with a box for each surface", () => {
    const rows = inventoryRows(FEATURES, SOURCES);
    expect(rows.map((row) => [row.name, row.surfaces])).toEqual([
      ["Search notes", ["ui", "mcp"]],
      ["Share a notebook", ["ui"]],
      ["Export to PDF", ["api"]],
    ]);
    expect(rows[0]).toMatchObject({
      key: "feat_search_ui",
      ids: { ui: "feat_search_ui", mcp: "feat_search_mcp" },
      description: "Find a note by the words in it.",
      sources: [{ url: "https://acme-notes.example/help/search" }],
    });
  });

  it("matches names however they are spaced or capitalised", () => {
    const rows = inventoryRows([
      ...FEATURES,
      {
        ...FEATURES[0],
        id: "feat_search_api",
        name: " search NOTES ",
        surface: "api",
      },
    ]);
    expect(rows[0].surfaces).toEqual(["ui", "api", "mcp"]);
    expect(rows).toHaveLength(3);
  });

  it("asks for a decision only when every page behind a feature went unread", () => {
    const decided = inventoryRows(FEATURES, SOURCES).map((row) => [
      row.name,
      row.needsDecision,
    ]);
    expect(decided).toEqual([
      ["Search notes", false],
      ["Share a notebook", false],
      ["Export to PDF", true],
    ]);
    // Without the search's links there is nothing to say a page went unread.
    expect(inventoryRows(FEATURES).some((row) => row.needsDecision)).toBe(
      false,
    );
  });
});

describe("inventoryReducer and summary", () => {
  const draft = () => initialInventoryDraft(at.inventoryReview());

  it("waits for a decision on features from unread pages", () => {
    const summary = summarizeInventory(draft());
    expect(summary.flagged.map((row) => row.name)).toEqual(["Export to PDF"]);
    expect(summary.listed.map((row) => row.name)).toEqual([
      "Search notes",
      "Share a notebook",
    ]);
    expect(summary.pending).toBe(1);
    expect(summary.onMcp).toBe(1);
    expect(inventoryBlocker(summary)).toBe("Keep or remove 1 feature first.");

    const kept = summarizeInventory(
      apply(draft(), { type: "decide", key: "feat_export_api", value: "keep" }),
    );
    expect(kept.pending).toBe(0);
    expect(kept.kept.map((row) => row.name)).toContain("Export to PDF");
    expect(inventoryBlocker(kept)).toBeUndefined();

    const undone = apply(
      draft(),
      { type: "decide", key: "feat_export_api", value: "remove" },
      { type: "decide", key: "feat_export_api", value: undefined },
    );
    expect(summarizeInventory(undone).pending).toBe(1);
  });

  it("ticks surfaces in UI, API, MCP order and removes features with undo", () => {
    let next = apply(draft(), {
      type: "toggle_surface",
      key: "feat_share_ui",
      surface: "mcp",
    });
    next = apply(next, {
      type: "toggle_surface",
      key: "feat_share_ui",
      surface: "api",
    });
    expect(next.rows[1].surfaces).toEqual(["ui", "api", "mcp"]);
    next = apply(next, {
      type: "toggle_surface",
      key: "feat_share_ui",
      surface: "ui",
    });
    expect(next.rows[1].surfaces).toEqual(["api", "mcp"]);

    next = apply(
      next,
      { type: "remove", key: "feat_search_ui" },
      { type: "remove", key: "feat_search_ui" },
    );
    expect(next.removed).toEqual(["feat_search_ui"]);
    expect(summarizeInventory(next).kept.map((row) => row.name)).toEqual([
      "Share a notebook",
    ]);
    next = apply(next, { type: "restore", key: "feat_search_ui" });
    expect(next.removed).toEqual([]);
  });

  it("adds features by hand, each needing a surface", () => {
    const added = apply(
      draft(),
      { type: "decide", key: "feat_export_api", value: "remove" },
      {
        type: "add",
        name: "Templates",
        sourceUrl: "https://acme-notes.example/templates",
      },
    );
    expect(added.rows[3]).toMatchObject({
      key: "hand-1",
      name: "Templates",
      surfaces: [],
      addedByHand: true,
      sources: [
        {
          url: "https://acme-notes.example/templates",
          title: null,
          sourceId: null,
        },
      ],
    });
    expect(inventoryBlocker(summarizeInventory(added))).toBe(
      "Choose where Templates is: UI, API or MCP.",
    );

    const two = apply(added, {
      type: "add",
      name: "Reminders",
      sourceUrl: "https://acme-notes.example/r",
    });
    expect(two.rows[4].key).toBe("hand-2");
    expect(inventoryBlocker(summarizeInventory(two))).toBe(
      "Choose where 2 features are: UI, API or MCP.",
    );
  });

  it("needs at least one feature kept", () => {
    const empty = initialInventoryDraft({
      inventory: {
        features: [],
        outcome: "by_hand",
        outcomeReason: null,
        writtenAt: 0,
      },
    });
    expect(inventoryBlocker(summarizeInventory(empty))).toBe(
      "Add at least one feature first.",
    );
  });
});

describe("inventoryInput", () => {
  it("approves one feature per ticked surface, keeping the search's ids", () => {
    const draft = apply(
      initialInventoryDraft(at.inventoryReview()),
      { type: "decide", key: "feat_export_api", value: "remove" },
      { type: "toggle_surface", key: "feat_share_ui", surface: "mcp" },
      {
        type: "add",
        name: "Templates",
        sourceUrl: "https://acme-notes.example/templates",
      },
      { type: "toggle_surface", key: "hand-1", surface: "ui" },
    );
    expect(inventoryInput(draft)).toEqual([
      {
        id: "feat_search_ui",
        name: "Search notes",
        surface: "ui",
        description: "Find a note by the words in it.",
        sources: [
          {
            url: "https://acme-notes.example/help/search",
            title: "Search your notes",
            sourceId: "src_search",
          },
        ],
      },
      {
        id: "feat_search_mcp",
        name: "Search notes",
        surface: "mcp",
        description: "Find a note by the words in it.",
        sources: [
          {
            url: "https://acme-notes.example/help/search",
            title: "Search your notes",
            sourceId: "src_search",
          },
        ],
      },
      {
        id: "feat_share_ui",
        name: "Share a notebook",
        surface: "ui",
        sources: [
          {
            url: "https://acme-notes.example/help/sharing",
            title: "Share a notebook",
            sourceId: "src_share",
          },
        ],
      },
      {
        name: "Share a notebook",
        surface: "mcp",
        sources: [
          {
            url: "https://acme-notes.example/help/sharing",
            title: "Share a notebook",
            sourceId: "src_share",
          },
        ],
      },
      {
        name: "Templates",
        surface: "ui",
        sources: [{ url: "https://acme-notes.example/templates" }],
      },
    ]);
  });

  it("sends at most ten sources a feature", () => {
    const sources = Array.from({ length: 12 }, (_, index) => ({
      url: `https://acme-notes.example/help/${index}`,
      title: null,
      sourceId: null,
    }));
    const draft = initialInventoryDraft({
      inventory: {
        features: [{ ...FEATURES[2], sources }],
        outcome: "complete",
        outcomeReason: null,
        writtenAt: 0,
      },
    });
    expect(inventoryInput(draft)[0].sources).toHaveLength(10);
  });
});

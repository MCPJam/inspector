import { describe, expect, it } from "vitest";
import { normalizeSteps, stepsToPromptTurns } from "../steps";

describe("App view steps (EFTW-130)", () => {
  const openApp = {
    id: "open",
    kind: "toolCall",
    serverName: "cad",
    toolName: "show_parts",
    arguments: {},
    entrypoint: "global",
  };
  const viewCheck = {
    id: "view",
    kind: "assert",
    assertion: {
      kind: "viewToolReturned",
      toolName: "show_parts",
      viewToolName: "read_view",
      fields: { selected: ["washer"] },
    },
  };

  it("keeps an entrypoint and a view tool check through normalization", () => {
    expect(normalizeSteps([openApp, viewCheck])).toEqual([openApp, viewCheck]);
  });

  it("normalizes a call without an entrypoint to the same bytes", () => {
    const call = {
      id: "c",
      kind: "toolCall",
      serverName: "cad",
      toolName: "show_parts",
      arguments: { page: 1 },
      renderTimeoutMs: 5000,
    };
    expect(JSON.stringify(normalizeSteps([call]))).toBe(JSON.stringify([call]));
  });

  // The turn model only feeds the editor's display and exports; the runner
  // refuses an entrypoint step (`step-executor.test.ts`) until it can open Apps.
  it("leaves a view tool check out of the turn model's DOM checks", () => {
    const [turn] = stepsToPromptTurns(normalizeSteps([openApp, viewCheck]));
    expect(turn?.pinnedToolCall?.toolName).toBe("show_parts");
    expect(turn?.widgetChecks ?? []).toEqual([]);
  });
});

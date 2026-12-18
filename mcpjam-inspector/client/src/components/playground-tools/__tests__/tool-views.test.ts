import { describe, expect, it } from "vitest";
import { CLIENT_SURFACES, PLAYGROUND_TOOLS } from "@/shared/client-surfaces";
import { PLAYGROUND_TOOL_MODULES } from "@/shared/playground-tool-modules";
import { REPLAY_TOOL_VIEWS } from "../replay-views";
import { PLAYGROUND_TOOL_VIEWS, type PlaygroundToolViews } from "../tool-views";

const VIEWED = Object.keys(
  PLAYGROUND_TOOL_VIEWS,
) as (keyof PlaygroundToolViews)[];

describe("PLAYGROUND_TOOL_VIEWS", () => {
  it("draws every tool that has its own modules, and no inline one", () => {
    const withModules = PLAYGROUND_TOOLS.filter(
      (tool) => PLAYGROUND_TOOL_MODULES[tool].length > 0,
    );
    expect([...VIEWED].sort()).toEqual([...withModules].sort());
  });

  it("registers a component, or components by name, for each tool", () => {
    for (const tool of VIEWED) {
      const view = PLAYGROUND_TOOL_VIEWS[tool];
      const parts = typeof view === "function" ? [view] : Object.values(view);
      expect(parts.length).toBeGreaterThan(0);
      for (const part of parts) expect(typeof part).toBe("function");
    }
  });
});

describe("REPLAY_TOOL_VIEWS", () => {
  it("draws only replay tools, with the full set's components", () => {
    const replayed = Object.keys(
      REPLAY_TOOL_VIEWS,
    ) as (keyof typeof REPLAY_TOOL_VIEWS)[];
    expect(replayed.length).toBeGreaterThan(0);
    for (const tool of replayed) {
      expect(CLIENT_SURFACES.replays.playgroundTools).toContain(tool);
      expect(REPLAY_TOOL_VIEWS[tool]).toBe(PLAYGROUND_TOOL_VIEWS[tool]);
    }
  });
});

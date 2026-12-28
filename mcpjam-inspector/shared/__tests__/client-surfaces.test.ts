import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CLIENT_SURFACES,
  CLIENT_SURFACE_IDS,
  PLAYGROUND_TOOLS,
  type ClientSurfaceId,
  type PlaygroundTool,
} from "../client-surfaces";
import { HARNESS_SURFACES, type HarnessSurface } from "../harness-descriptors";
import { PLAYGROUND_TOOL_MODULES } from "../playground-tool-modules";
import {
  PLAYGROUND_TOOL_NAMES,
  PRODUCT_CHROME_NAMES,
} from "../playground-tool-names";

/**
 * Where a turn on each harness surface is drawn. A harness surface added
 * without a line here fails the type check and this test.
 */
const DRAWN_ON: Record<HarnessSurface, readonly ClientSurfaceId[]> = {
  playground: ["playground", "compare-lanes", "record-pane"],
  api: ["api"],
  evals: ["evals", "real-client-harness-runs"],
  events: ["events"],
  swarms: ["swarms", "real-client-harness-runs"],
  "user-testing": ["user-testing"],
  guests: ["playground", "user-testing"],
  local: ["playground", "evals"],
};

const REVIEW: readonly PlaygroundTool[] = [
  "trace-views",
  "request-payloads",
  "tool-debug-tabs",
];
/** What each surface gets. A surface added without a row fails here. */
const EXPECTED: Record<
  ClientSurfaceId,
  { adapter: string; tools: readonly PlaygroundTool[] }
> = {
  playground: { adapter: "playground", tools: PLAYGROUND_TOOLS },
  "compare-lanes": { adapter: "playground", tools: PLAYGROUND_TOOLS },
  "record-pane": {
    adapter: "playground",
    tools: [
      "system-prompt",
      "tool-approval-switch",
      "client-chip",
      "tool-debug-tabs",
      "token-popover",
      "results-panel",
      "save-as-test-case",
      "add-server",
    ],
  },
  replays: { adapter: "replay", tools: REVIEW },
  "user-testing": { adapter: "tester", tools: [] },
  swarms: { adapter: "run", tools: [] },
  evals: { adapter: "run", tools: [] },
  api: { adapter: "none", tools: [] },
  events: { adapter: "none", tools: [] },
  "real-client-harness-runs": { adapter: "none", tools: [] },
};

it("classifies every surface and nothing else", () => {
  expect(Object.keys(CLIENT_SURFACES).sort()).toEqual(
    [...CLIENT_SURFACE_IDS].sort(),
  );
  expect(Object.keys(EXPECTED).sort()).toEqual([...CLIENT_SURFACE_IDS].sort());
});

describe.each(CLIENT_SURFACE_IDS)("%s", (id) => {
  const surface = CLIENT_SURFACES[id];

  it("has the adapter and Playground tools it was approved with", () => {
    expect(surface.adapter).toBe(EXPECTED[id].adapter);
    expect([...surface.playgroundTools].sort()).toEqual(
      [...EXPECTED[id].tools].sort(),
    );
  });

  it("shows Playground tools only to a person who debugs or authors", () => {
    const debugs = ["developer", "author", "reviewer"].includes(
      surface.audience,
    );
    expect(surface.playgroundTools.length > 0).toBe(debugs);
  });

  it("has a screen exactly when it has an adapter", () => {
    const screenless = surface.layouts.every(
      (layout) => layout === "no-screen" || layout === "vendor-client",
    );
    expect(surface.adapter === "none").toBe(screenless);
  });
});

describe.each(HARNESS_SURFACES)("harness surface %s", (harnessSurface) => {
  it("is drawn on a registry surface, or has no screen", () => {
    expect(DRAWN_ON[harnessSurface].length).toBeGreaterThan(0);
    for (const id of DRAWN_ON[harnessSurface]) {
      expect(CLIENT_SURFACE_IDS).toContain(id);
    }
  });
});

it("has no screen for api and events", () => {
  for (const harnessSurface of ["api", "events"] as const) {
    for (const id of DRAWN_ON[harnessSurface]) {
      expect(CLIENT_SURFACES[id].layouts).toEqual(["no-screen"]);
    }
  }
});

it("names what every Playground tool renders", () => {
  expect(Object.keys(PLAYGROUND_TOOL_NAMES).sort()).toEqual(
    [...PLAYGROUND_TOOLS].sort(),
  );
  for (const tool of PLAYGROUND_TOOLS) {
    expect(PLAYGROUND_TOOL_NAMES[tool].length).toBeGreaterThan(0);
  }
  expect(PRODUCT_CHROME_NAMES.map(({ name }) => String(name))).toEqual([
    "Upgrade",
    "Onboard your agent to MCPJam",
    "Star MCPJam/inspector on GitHub",
    "Ask MCPJam",
  ]);
});

describe("PLAYGROUND_TOOL_MODULES", () => {
  const clientSrc = fileURLToPath(
    new URL("../../client/src/", import.meta.url),
  );

  it("says where every Playground tool lives, except the two drawn inline", () => {
    expect(Object.keys(PLAYGROUND_TOOL_MODULES).sort()).toEqual(
      [...PLAYGROUND_TOOLS].sort(),
    );
    const inline = PLAYGROUND_TOOLS.filter(
      (tool) => PLAYGROUND_TOOL_MODULES[tool].length === 0,
    );
    expect(inline).toEqual(["tool-approval-switch", "inline-edit"]);
  });

  // A module that moved would drop out of the import guard's forbidden list.
  it.each(Object.values(PLAYGROUND_TOOL_MODULES).flat())(
    "names %s where it lives",
    (pattern) => {
      expect(pattern.startsWith("@/")).toBe(true);
      const path = `${clientSrc}${pattern.slice(2).replace(/\/\*\*$/, "")}`;
      const candidates = pattern.endsWith("/**")
        ? [path]
        : [".ts", ".tsx", "/index.ts", "/index.tsx"].map((end) => path + end);
      expect(candidates.some((candidate) => existsSync(candidate))).toBe(true);
    },
  );
});

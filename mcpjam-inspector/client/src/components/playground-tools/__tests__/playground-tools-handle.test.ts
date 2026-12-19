import { describe, expect, it } from "vitest";
import {
  CLIENT_SURFACE_IDS,
  CLIENT_SURFACES,
  PLAYGROUND_TOOLS,
} from "@/shared/client-surfaces";
import { createPlaygroundTools } from "../playground-tools-handle";

const hasTools = (surface: (typeof CLIENT_SURFACE_IDS)[number]) =>
  CLIENT_SURFACES[surface].playgroundTools.length > 0;

describe("createPlaygroundTools", () => {
  it.each(CLIENT_SURFACE_IDS.filter((surface) => !hasTools(surface)))(
    "refuses %s, which shows no Playground tools",
    (surface) => {
      expect(() => createPlaygroundTools(surface)).toThrow(
        `The ${surface} surface shows no Playground tools`,
      );
    },
  );

  it.each(CLIENT_SURFACE_IDS.filter(hasTools))(
    "gives %s exactly the tools the registry declares",
    (surface) => {
      const handle = createPlaygroundTools(surface);
      const declared = CLIENT_SURFACES[surface].playgroundTools;
      expect(handle.surface).toBe(surface);
      expect(handle.tools).toEqual(declared);
      for (const tool of PLAYGROUND_TOOLS) {
        expect(handle.has(tool)).toBe(declared.includes(tool));
      }
      expect(Object.isFrozen(handle)).toBe(true);
    },
  );

  it("carries conversation decorators only once a surface sets them", () => {
    expect(createPlaygroundTools("playground").decorators).toEqual({});
    const highlighter = {
      focusMessageId: "m2",
      highlightedMessageIds: ["m1", "m2"],
      navigationKey: 1,
    };
    const messageWrapper = () => ({ "data-source-range": "0-1" });
    expect(
      createPlaygroundTools("replays", { highlighter, messageWrapper })
        .decorators,
    ).toEqual({ highlighter, messageWrapper });
    const recorder = { recordCapable: true };
    expect(
      createPlaygroundTools("record-pane", { recorder }).decorators.recorder,
    ).toBe(recorder);
  });
});

import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import {
  HOST_CONFIG_FEATURES_HEADER,
  hostConfigForCaller,
  keepHiddenToolResultRules,
  withoutModelVisibleStructuredContent,
} from "../host-config-compat.js";

describe("withoutModelVisibleStructuredContent", () => {
  it("removes only the client rule", () => {
    expect(
      withoutModelVisibleStructuredContent({
        modelId: "m",
        modelVisibleMcpToolResults: {
          directContent: { image: false },
          structuredContent: "preferred",
        },
      }),
    ).toEqual({
      modelId: "m",
      modelVisibleMcpToolResults: { directContent: { image: false } },
    });
  });

  it("drops a policy that held only the rule, as a released SDK would never have seen it", () => {
    expect(
      withoutModelVisibleStructuredContent({
        modelId: "m",
        modelVisibleMcpToolResults: { structuredContent: "fallback" },
      }),
    ).toEqual({ modelId: "m" });
  });

  it("returns a config without the rule unchanged", () => {
    const config = { modelId: "m", modelVisibleMcpToolResults: {} };
    expect(withoutModelVisibleStructuredContent(config)).toBe(config);
  });
});

describe("host config feature negotiation", () => {
  const stored = {
    modelVisibleMcpToolResults: {
      structuredContent: "both",
      directCall: "opencode",
      directContent: { image: true },
    },
  };
  const update = { modelVisibleMcpToolResults: { directContent: { image: false } } };
  const app = new Hono().get("/", (c) =>
    c.json({ read: hostConfigForCaller(c, stored), write: keepHiddenToolResultRules(c, stored, update) }),
  );
  it("honors an explicit clear from a caller without either feature", async () => {
    const clear = { modelVisibleMcpToolResults: null };
    const clearingApp = new Hono().get("/", (c) =>
      c.json(keepHiddenToolResultRules(c, stored, clear)),
    );
    expect(await (await clearingApp.request("/")).json()).toEqual(clear);
  });
  it.each([
    ["", {}, { structuredContent: "both", directCall: "opencode" }],
    ["model-visible-structured-content", { structuredContent: "both" }, { directCall: "opencode" }],
    ["model-visible-structured-content,model-visible-direct-call", { structuredContent: "both", directCall: "opencode" }, {}],
  ])("preserves only fields hidden from a caller that sends '%s'", async (features, visible, hidden) => {
    const response = await app.request("/", { headers: { [HOST_CONFIG_FEATURES_HEADER]: features } });
    expect(await response.json()).toEqual({
      read: { modelVisibleMcpToolResults: { ...visible, directContent: { image: true } } },
      write: { modelVisibleMcpToolResults: { ...hidden, directContent: { image: false } } },
    });
  });
});

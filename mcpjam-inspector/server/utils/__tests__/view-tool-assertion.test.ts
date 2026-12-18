import { describe, expect, it, vi } from "vitest";
import { checkViewToolReturned, type ViewToolCheckHarness } from "../view-tool-assertion.js";

const readView = {
  name: "read_view",
  description: "Read",
  inputSchema: { type: "object" as const, properties: { id: { type: "string" } }, additionalProperties: false },
  annotations: { readOnlyHint: true },
};

function fakeHarness(overrides: Partial<ViewToolCheckHarness["viewTools"]> = {}, active = "app-1") {
  const harness = {
    getMountedWidgetId: vi.fn(() => active),
    showMountedApp: vi.fn(async (id: string) => {
      active = id;
      return true;
    }),
    isWidgetMounted: vi.fn(() => true),
    viewTools: {
      list: vi.fn(async () => ({ viewId: active, tools: [readView] })),
      callForCheck: vi.fn(async () => ({ content: [{ type: "text" as const, text: "Board: 3 parts" }], structuredContent: { parts: [1, 2, 3] } })),
      ...overrides,
    },
  };
  return harness;
}

const assertion = (more: Record<string, unknown>) => ({
  kind: "viewToolReturned" as const,
  toolName: "show_parts",
  viewToolName: "read_view",
  ...more,
});

describe("checkViewToolReturned", () => {
  it("shows the App it checks first, then deep-compares each field", async () => {
    const harness = fakeHarness({}, "other-app");
    await expect(checkViewToolReturned(harness, "app-1", assertion({ fields: { parts: [1, 2, 3] } }))).resolves.toEqual({ ok: true });
    expect(harness.showMountedApp).toHaveBeenCalledWith("app-1");
    expect(harness.viewTools.callForCheck).toHaveBeenCalledWith("app-1", "read_view", {}, expect.any(AbortSignal));
  });

  it("finds contains in the text content too", async () => {
    await expect(checkViewToolReturned(fakeHarness(), "app-1", assertion({ contains: "3 parts" }))).resolves.toEqual({ ok: true });
  });

  it("says a field the App left out is missing", async () => {
    await expect(checkViewToolReturned(fakeHarness(), "app-1", assertion({ fields: { total: 3 } }))).resolves.toEqual({
      ok: false,
      reason: 'read_view returned no total. The App answered {"parts":[1,2,3]}.',
    });
  });

  it("fails on an error result, showing it, and cuts a long answer short", async () => {
    const long = "x".repeat(600);
    const harness = fakeHarness({ callForCheck: vi.fn(async () => ({ content: [{ type: "text" as const, text: long }], isError: true })) });
    const outcome = await checkViewToolReturned(harness, "app-1", assertion({ contains: "x" }));
    expect(outcome).toEqual({ ok: false, reason: `read_view returned an error. The App answered ${"x".repeat(500)}….` });
  });

  it("checks the arguments against the tool's input before calling it", async () => {
    const harness = fakeHarness();
    await expect(checkViewToolReturned(harness, "app-1", assertion({ arguments: { id: 4 }, contains: "x" }))).resolves.toEqual({
      ok: false,
      reason: "The check's arguments don't fit the input read_view accepts. Change them to match its input schema.",
    });
    expect(harness.viewTools.callForCheck).not.toHaveBeenCalled();
  });

  it("says when the App publishes no tools at all", async () => {
    const harness = fakeHarness({ list: vi.fn(async () => ({ viewId: "app-1", tools: [] })) });
    await expect(checkViewToolReturned(harness, "app-1", assertion({ contains: "x" }))).resolves.toEqual({
      ok: false,
      reason: "The App publishes no tools. Check that it registers read_view when it opens.",
    });
  });

  it("says the App closed when it went away during the call", async () => {
    const harness = fakeHarness({ callForCheck: vi.fn(async () => { throw new Error("View is unavailable"); }) });
    harness.isWidgetMounted.mockReturnValue(false);
    await expect(checkViewToolReturned(harness, "app-1", assertion({ contains: "x" }))).resolves.toEqual({
      ok: false,
      reason: "The App closed before the check could call read_view. Check that no earlier step closes or replaces it.",
    });
  });

  it("says the call failed when the App is still there", async () => {
    const harness = fakeHarness({ callForCheck: vi.fn(async () => { throw new Error("Tool result exceeds the 256 KiB limit"); }) });
    await expect(checkViewToolReturned(harness, "app-1", assertion({ contains: "x" }))).resolves.toEqual({
      ok: false,
      reason: "Couldn't call read_view in the App. Run the case again.",
    });
  });
});

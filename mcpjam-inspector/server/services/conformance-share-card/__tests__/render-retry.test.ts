import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConformanceShareCardData } from "@/shared/conformance-share-card";
import { renderConformanceShareCardPng } from "../render.js";

// Chromium fails this way too rarely to test with a real one, so the page is a
// fake here (render.test.ts draws in the real one). Each `withStaticPage` call
// stands for one fresh context.
const { screenshot, withStaticPage } = vi.hoisted(() => {
  const screenshot = vi.fn<() => Promise<Uint8Array>>();
  const page = { setContent: async () => {}, screenshot };
  const withStaticPage = vi.fn(
    (_viewport: unknown, draw: (context: unknown) => Promise<unknown>) =>
      draw({ newPage: async () => page }),
  );
  return { screenshot, withStaticPage };
});
vi.mock("../../headless-chromium.js", () => ({
  closeHeadlessChromium: async () => {},
  inlineFontFaceCss: async () => "",
  withStaticPage,
}));

const CARD: ConformanceShareCardData = {
  serverName: null,
  score: 100,
  outcome: "passed",
  applicable: 16,
  passed: 16,
  failed: 0,
  couldNotRun: 0,
  notApplicable: 0,
  pending: 0,
  advisoryCount: 0,
  protocolVersion: "2025-11-25",
  suites: [
    { kind: "protocol", applicable: 16, passed: 16, failed: 0, couldNotRun: 0 },
  ],
  siteLabel: "app.mcpjam.com",
};

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

/** The error as Playwright gives it, copied from a CI run it failed. */
const noScreenshot = () =>
  new Error(
    [
      "page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot",
      "Call log:",
      "  - taking page screenshot",
      "  - waiting for fonts to load...",
      "  - fonts loaded",
      "",
    ].join("\n"),
  );

describe("renderConformanceShareCardPng when Chromium gives no screenshot", () => {
  beforeEach(() => {
    screenshot.mockReset();
    withStaticPage.mockClear();
  });

  it("draws the card again in a fresh context", async () => {
    screenshot.mockRejectedValueOnce(noScreenshot()).mockResolvedValueOnce(PNG);

    await expect(renderConformanceShareCardPng(CARD)).resolves.toBe(PNG);
    expect(withStaticPage).toHaveBeenCalledTimes(2);
  });

  it("throws when the second try fails too", async () => {
    const second = noScreenshot();
    screenshot
      .mockRejectedValueOnce(noScreenshot())
      .mockRejectedValueOnce(second)
      .mockResolvedValue(PNG);

    await expect(renderConformanceShareCardPng(CARD)).rejects.toBe(second);
    expect(withStaticPage).toHaveBeenCalledTimes(2);
  });

  it("does not try again after any other error", async () => {
    const timeout = new Error("page.screenshot: Timeout 15000ms exceeded.");
    screenshot.mockRejectedValueOnce(timeout).mockResolvedValue(PNG);

    await expect(renderConformanceShareCardPng(CARD)).rejects.toBe(timeout);
    expect(withStaticPage).toHaveBeenCalledTimes(1);
  });
});

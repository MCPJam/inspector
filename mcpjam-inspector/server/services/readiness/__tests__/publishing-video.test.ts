import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "playwright";
import {
  observePublishingVideo,
  verifyPublishingVideo,
} from "../publishing-video.js";

const origin = "https://walkthrough.example";
const sample = new URL("./fixtures/reviewer-walkthrough.webm", import.meta.url);
async function observe(
  browser: Browser,
  setup: (page: Page) => Promise<void>,
  timeout = 5_000,
) {
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
  });
  try {
    const page = await context.newPage();
    await setup(page);
    return await observePublishingVideo(
      page,
      origin + "/review",
      AbortSignal.timeout(20_000),
      timeout,
    );
  } finally {
    await context.close();
  }
}

describe("signed-out walkthrough playback", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser?.close();
  });
  it("requires decoded, advancing video frames in an anonymously accessible embedded player", async () => {
    const video = await readFile(sample);
    const result = await observe(browser, async (page) => {
      await page.route(origin + "/**", (route) => {
        switch (new URL(route.request().url()).pathname) {
          case "/review":
            return route.fulfill({
              contentType: "text/html",
              body: '<iframe src="/embed"></iframe>',
            });
          case "/embed":
            return route.fulfill({
              contentType: "text/html",
              body: '<video controls src="/sample.webm"></video>',
            });
          default:
            return route.fulfill({ contentType: "video/webm", body: video });
        }
      });
    });
    expect(result.status).toBe("passed");
  });
  it("recognizes an HTTP 200 private Drive-style sharing page", async () => {
    const result = await observe(browser, async (page) => {
      await page.route(origin + "/**", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: "<h1>You need access</h1><button>Request access</button>",
        }),
      );
    });
    expect(result.status).toBe("failed");
    expect(result.observation).toContain("access request");
  });
  it("leaves a reachable landing page without observable video unverified", async () => {
    const result = await observe(
      browser,
      async (page) => {
        await page.route(origin + "/**", (route) =>
          route.fulfill({
            contentType: "text/html",
            body: "<h1>Reviewer walkthrough</h1>",
          }),
        );
      },
      1000,
    );
    expect(result.status).toBe("unverified");
  });
  it("records a video decoding failure as an observed player error", async () => {
    const result = await observe(
      browser,
      async (page) => {
        await page.route(origin + "/**", (route) =>
          route.request().url().endsWith("broken.webm")
            ? route.fulfill({
                contentType: "video/webm",
                body: "not video bytes",
              })
            : route.fulfill({
                contentType: "text/html",
                body: '<video controls src="/broken.webm"></video>',
              }),
        );
      },
      4000,
    );
    expect(result.status).toBe("failed");
  });
  it("rejects a private destination or embedded password before opening a browser", async () => {
    for (const url of [
      "http://127.0.0.1/example",
      "https://localhost/video",
      "https://username:password@walkthrough.example/video",
    ]) {
      const result = await verifyPublishingVideo(url);
      expect(result.status).toBe("failed");
      expect(result.url).toBe("");
      expect(result.observation).not.toContain("username:password");
    }
  });
});

/**
 * A local turn drives the Browser pane's browser when the pane has one open,
 * and launches its own window when it hasn't. Evidence: fixture (a recorded
 * daemon client; no browser is launched).
 */
import { describe, expect, it, vi } from "vitest";
import { createLocalConnectorRegistry } from "../local-connectors";
import { createLocalWebClientEnvironment } from "../local-web-client-environment";
import type { FindPaneBrowser } from "../local-pane-browser";

const SITES = ["https://claude.ai"];

/** The pane's browser, as the local session registry hands it back. */
function paneBrowser(response: Record<string, unknown> = {
  status: "ok",
  result: { ok: true, output: { url: "https://claude.ai/new" } },
  bootId: "boot-1",
}) {
  const sendCommand = vi.fn(async () => response);
  const status = vi.fn(async () => ({ kind: "ok" as const, bootId: "boot-1", features: ["element-text"] }));
  const browser = { handle: { bootId: "boot-1", client: { sendCommand, status } } } as never;
  return { browser, sendCommand };
}

function environment(find: FindPaneBrowser, launch = vi.fn()) {
  return {
    launch,
    env: createLocalWebClientEnvironment({
      vendor: "claude",
      publicBaseUrl: "https://tunnel.example",
      profileDir: "/profiles/claude-profile",
      headless: true,
      registry: createLocalConnectorRegistry(),
      launch,
      findPaneBrowser: find,
      projectId: "project-1",
      chatSessionId: "chat-1",
      profileWaitMs: 30,
      profilePollMs: 10,
    }),
  };
}

describe("a local turn's browser", () => {
  it("drives the pane's browser for the turn's chat and launches no window", async () => {
    const { browser, sendCommand } = paneBrowser();
    const find = vi.fn<FindPaneBrowser>(() => browser);
    const { env, launch } = environment(find);
    const opened = await env.openBrowser({ webAccountId: "local:claude", sites: SITES });
    await opened.driver.navigate("https://claude.ai/new");
    await opened.driver.press("ArrowRight", '[data-testid="add-menu-plugins"]');
    expect(find).toHaveBeenCalledWith({ projectId: "project-1", chatSessionId: "chat-1" });
    expect(launch).not.toHaveBeenCalled();
    expect(opened.driver.pressesOnElement).toBe(true);
    expect(sendCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "agent",
        action: expect.objectContaining({
          kind: "act",
          verb: "press",
          target: { selector: '[data-testid="add-menu-plugins"]' },
          value: "ArrowRight",
        }),
      }),
      "boot-1",
    );
    // Another turn waits for this one; closing lets go without closing the pane's browser.
    await expect(env.openBrowser({ webAccountId: "local:claude", sites: SITES })).rejects.toMatchObject({
      failure: { kind: "turn_running" },
    });
    await opened.close();
    await (await env.openBrowser({ webAccountId: "local:claude", sites: SITES })).close();
  });

  it("keeps the pane's browser on the vendor's sites", async () => {
    const { browser, sendCommand } = paneBrowser();
    const { env } = environment(() => browser);
    const opened = await env.openBrowser({ webAccountId: "local:claude", sites: SITES });
    await expect(opened.driver.navigate("https://example.com/")).rejects.toMatchObject({ code: "site_blocked" });
    expect(sendCommand).not.toHaveBeenCalled();
    await opened.close();
  });

  it("waits for the person when they hold the pane's browser", async () => {
    const { browser } = paneBrowser({ status: "lease_blocked", lease: { state: "held" }, bootId: "boot-1" });
    const { env } = environment(() => browser);
    const opened = await env.openBrowser({ webAccountId: "local:claude", sites: SITES });
    await expect(opened.driver.click("#send")).rejects.toMatchObject({ code: "person_has_browser" });
    await opened.close();
  });

  it("launches its own window when the pane has no browser open", async () => {
    const close = vi.fn(async () => {});
    const launch = vi.fn(async () => {
      throw new Error("no window in this test");
    });
    const { env } = environment(() => undefined, launch);
    await expect(env.openBrowser({ webAccountId: "local:claude", sites: SITES })).rejects.toThrow(
      "no window in this test",
    );
    expect(launch).toHaveBeenCalledWith("/profiles/claude-profile", { headless: true });
    expect(close).not.toHaveBeenCalled();
  });
});

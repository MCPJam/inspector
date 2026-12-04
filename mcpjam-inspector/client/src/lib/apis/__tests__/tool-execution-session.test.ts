import { afterEach, describe, expect, it, vi } from "vitest";

describe("tools session ownership", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("creates a fresh in-memory owner for each tab module instance", async () => {
    const randomUUID = vi.spyOn(globalThis.crypto, "randomUUID");
    randomUUID.mockReturnValueOnce("tab-one").mockReturnValueOnce("tab-two");
    vi.resetModules();

    const firstTab = await import("../tool-execution-session");
    const firstSession = firstTab.toolsSessionHeaders()["X-MCP-Tools-Session"];
    expect(firstTab.toolsSessionHeaders()["X-MCP-Tools-Session"]).toBe(
      firstSession,
    );
    expect(sessionStorage.length).toBe(0);

    vi.resetModules();
    const secondTab = await import("../tool-execution-session");
    const secondSession =
      secondTab.toolsSessionHeaders()["X-MCP-Tools-Session"];

    expect(secondSession).toBe("tab-two");
    expect(firstSession).not.toBe(secondSession);
    expect(sessionStorage.length).toBe(0);
  });
});

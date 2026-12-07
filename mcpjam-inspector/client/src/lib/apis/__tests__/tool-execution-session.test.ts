import { afterEach, describe, expect, it, vi } from "vitest";

describe("tools session ownership", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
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
    expect(localStorage.length).toBe(0);

    vi.resetModules();
    const secondTab = await import("../tool-execution-session");
    const secondSession =
      secondTab.toolsSessionHeaders()["X-MCP-Tools-Session"];

    expect(secondSession).toBe("tab-two");
    expect(firstSession).not.toBe(secondSession);
    expect(sessionStorage.length).toBe(0);
  });

  it("lazily uses getRandomValues when randomUUID is unavailable", async () => {
    const values = Uint8Array.from({ length: 16 }, (_, index) => index);
    const getRandomValues = vi.fn((bytes: Uint8Array) => {
      bytes.set(values);
      return bytes;
    });
    vi.stubGlobal("crypto", { getRandomValues });
    vi.resetModules();

    const session = await import("../tool-execution-session");
    expect(getRandomValues).not.toHaveBeenCalled();

    const first = session.toolsSessionHeaders()["X-MCP-Tools-Session"];
    expect(first).toBe("00010203-0405-4607-8809-0a0b0c0d0e0f");
    expect(session.toolsSessionHeaders()["X-MCP-Tools-Session"]).toBe(first);
    expect(getRandomValues).toHaveBeenCalledTimes(1);
    expect(sessionStorage.length).toBe(0);
    expect(localStorage.length).toBe(0);
  });

  it("gives a recovery step when secure randomness is unavailable", async () => {
    vi.stubGlobal("crypto", undefined);
    vi.resetModules();

    const session = await import("../tool-execution-session");
    expect(() => session.toolsSessionHeaders()).toThrow(
      "Couldn't start the tool. Update your browser and reopen Inspector.",
    );
  });
});

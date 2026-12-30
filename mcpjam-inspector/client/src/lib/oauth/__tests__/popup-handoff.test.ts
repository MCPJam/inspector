import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startOAuthPopupHandoff } from "../popup-handoff";

describe("startOAuthPopupHandoff — Electron popup pre-authorization", () => {
  const originalElectronApi = window.electronAPI;
  let openSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    openSpy = vi.spyOn(window, "open").mockReturnValue(null);
  });

  afterEach(() => {
    openSpy.mockRestore();
    if (originalElectronApi === undefined) {
      delete window.electronAPI;
    } else {
      window.electronAPI = originalElectronApi;
    }
  });

  it("registers the exact (url, frameName) via electronAPI.oauth.authorizePopup BEFORE window.open", () => {
    const order: string[] = [];
    const authorizePopup = vi.fn(() => {
      order.push("authorizePopup");
      return true;
    });
    openSpy.mockImplementation(() => {
      order.push("window.open");
      return null;
    });

    window.electronAPI = {
      oauth: {
        onCallback: vi.fn(),
        removeCallback: vi.fn(),
        authorizePopup,
      },
    } as unknown as typeof window.electronAPI;

    const authUrl = "https://auth.example.com/authorize?client_id=abc&state=st1";
    const handoff = startOAuthPopupHandoff({
      authorizationUrl: authUrl,
      flow: "debugger",
      onResult: vi.fn(),
    });
    handoff.cancel();

    expect(order).toEqual(["authorizePopup", "window.open"]);
    expect(authorizePopup).toHaveBeenCalledTimes(1);
    const [req] = authorizePopup.mock.calls[0];
    expect(req.url).toBe(authUrl);
    expect(req.frameName).toMatch(/^oauth_authorization_\d+$/);
    expect(openSpy).toHaveBeenCalledWith(
      authUrl,
      req.frameName,
      expect.stringContaining("width=600"),
    );
  });

  it("still opens the popup normally when running in a standard web browser without electronAPI", () => {
    delete window.electronAPI;
    const authUrl = "https://auth.example.com/authorize?client_id=abc&state=st2";
    const handoff = startOAuthPopupHandoff({
      authorizationUrl: authUrl,
      flow: "debugger",
      onResult: vi.fn(),
    });
    handoff.cancel();

    expect(openSpy).toHaveBeenCalledWith(
      authUrl,
      expect.stringMatching(/^oauth_authorization_\d+$/),
      expect.any(String),
    );
  });
});

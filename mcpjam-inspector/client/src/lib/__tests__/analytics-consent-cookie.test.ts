import { afterEach, expect, it, vi } from "vitest";
import { setAnalyticsConsent } from "../analytics-consent";

function client() {
  return {
    opt_in_capturing: vi.fn(),
    opt_out_capturing: vi.fn(),
    is_capturing: vi.fn(() => false),
    clear_opt_in_out_capturing: vi.fn(),
    set_config: vi.fn(),
  };
}

function serverCookie(): string | undefined {
  return document.cookie
    .split("; ")
    .find((entry) => entry.startsWith("mcpjam-analytics-consent="))
    ?.split("=")[1];
}

afterEach(() => {
  window.localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  vi.restoreAllMocks();
});

it("shares each choice with the server's events", () => {
  window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__ = true;
  setAnalyticsConsent(client(), "granted");
  expect(serverCookie()).toBe("granted");
  setAnalyticsConsent(client(), "denied");
  expect(serverCookie()).toBe("denied");
});

it("removes the server's copy when another tab clears the choice", () => {
  setAnalyticsConsent(client(), "granted");
  window.localStorage.clear();
  window.dispatchEvent(new StorageEvent("storage", { key: null }));
  expect(serverCookie()).toBeUndefined();
});

it("shares a refusal storage would not keep", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("blocked", "QuotaExceededError");
  });
  setAnalyticsConsent(client(), "denied");
  expect(serverCookie()).toBe("denied");
});

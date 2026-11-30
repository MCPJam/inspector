import { beforeEach, expect, it, vi } from "vitest";
import { startWorkosAuth } from "../workos-auth-start";
import { useInAppBrowserSignInStore } from "@/stores/in-app-browser-sign-in-store";

const X_IOS =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22A3354 Twitter for iPhone/10.70";
const SAFARI_IOS =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

beforeEach(() => useInAppBrowserSignInStore.getState().dismiss());

it("starts sign-in in a normal browser", async () => {
  const start = vi.fn();
  await expect(
    startWorkosAuth(start, "https://app.mcpjam.com", SAFARI_IOS),
  ).resolves.toBe("started");
  expect(start).toHaveBeenCalledOnce();
  expect(useInAppBrowserSignInStore.getState().appName).toBeNull();
});

it("holds sign-in and asks to switch browsers inside an in-app browser", async () => {
  const start = vi.fn();
  await expect(
    startWorkosAuth(start, "https://caniuse.dev", X_IOS),
  ).resolves.toBe("deferred");
  expect(start).not.toHaveBeenCalled();
  const state = useInAppBrowserSignInStore.getState();
  expect(state.appName).toBe("X");
  state.continueHere?.();
  expect(start).toHaveBeenCalledOnce();
});

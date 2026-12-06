import { beforeEach, expect, it, vi } from "vitest";
import { startWorkosAuth } from "../workos-auth-start";
import { useInAppBrowserSignInStore } from "@/stores/in-app-browser-sign-in-store";

const attempt = { intent: "sign_in", location: "app" } as const;
const X_IOS =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22A3354 Twitter for iPhone/10.70";
const SAFARI_IOS =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

beforeEach(() => useInAppBrowserSignInStore.getState().answer(false));

it("starts sign-in in a normal browser", async () => {
  const start = vi.fn();
  await expect(
    startWorkosAuth(start, attempt, "https://app.mcpjam.com", SAFARI_IOS),
  ).resolves.toBe("started");
  expect(start).toHaveBeenCalledOnce();
  expect(useInAppBrowserSignInStore.getState().open).toBe(false);
});

it("holds sign-in inside an in-app browser and starts it on Continue here", async () => {
  const start = vi.fn();
  const result = startWorkosAuth(start, attempt, "https://caniuse.dev", X_IOS);
  await vi.waitFor(() =>
    expect(useInAppBrowserSignInStore.getState()).toMatchObject({
      open: true,
      appName: "X",
    }),
  );
  expect(start).not.toHaveBeenCalled();
  useInAppBrowserSignInStore.getState().answer(true);
  await expect(result).resolves.toBe("started");
  expect(start).toHaveBeenCalledOnce();
});

it("reports blocked when the in-app prompt is closed", async () => {
  const start = vi.fn();
  const result = startWorkosAuth(start, attempt, "https://caniuse.dev", X_IOS);
  await vi.waitFor(() =>
    expect(useInAppBrowserSignInStore.getState()).toMatchObject({
      open: true,
      appName: "X",
    }),
  );
  useInAppBrowserSignInStore.getState().answer(false);
  await expect(result).resolves.toBe("blocked");
  expect(start).not.toHaveBeenCalled();
});

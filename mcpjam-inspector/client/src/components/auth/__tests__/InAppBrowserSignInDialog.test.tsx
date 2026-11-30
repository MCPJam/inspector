import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InAppBrowserSignInDialog } from "../InAppBrowserSignInDialog";
import { useInAppBrowserSignInStore } from "@/stores/in-app-browser-sign-in-store";

const copyToClipboard = vi.hoisted(() => vi.fn(async () => true));
vi.mock("@/lib/clipboard", () => ({ copyToClipboard }));

beforeEach(() => useInAppBrowserSignInStore.getState().dismiss());
afterEach(() => vi.unstubAllGlobals());

function open(start = vi.fn()) {
  render(<InAppBrowserSignInDialog />);
  act(() => useInAppBrowserSignInStore.getState().show("X", start));
  return start;
}

it("names the app and copies the current page link", async () => {
  open();
  expect(screen.getByRole("dialog")).toHaveTextContent(
    "Google sign-in doesn’t work in X’s browser",
  );
  fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
  expect(copyToClipboard).toHaveBeenCalledWith(globalThis.location.href);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Link copied" })).toBeVisible(),
  );
});

it("continues sign-in here when asked", () => {
  const start = open();
  fireEvent.click(screen.getByRole("button", { name: "Continue here" }));
  expect(start).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("offers an Android intent instead of copying", () => {
  vi.stubGlobal("navigator", {
    ...navigator,
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 TwitterAndroid",
  });
  open();
  expect(
    screen.getByRole("link", { name: "Open in browser" }).getAttribute("href"),
  ).toMatch(/^intent:\/\//);
  expect(screen.queryByRole("button", { name: "Copy link" })).toBeNull();
});

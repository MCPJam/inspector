import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelSignIn,
  finishSignIn,
  resetSignInsForTests,
  withSignIn,
} from "@/lib/oauth/sign-in-claims";
import { CancelSignInButton } from "../CancelSignInButton";

vi.mock("@/lib/apis/web/context", () => ({
  tryResolveProjectServer: () => null,
}));

afterEach(resetSignInsForTests);

const signIn = (
  overrides: { keepsConnection?: boolean } = {},
  reach: "connecting" | "opening" | "browser" = "browser",
) =>
  act(async () => {
    void withSignIn(
      { serverName: "mail", restart: vi.fn(), ...overrides },
      () => undefined,
      async ({ control }) => {
        if (reach !== "connecting") control.onStart?.(vi.fn());
        control.onAuthorizationState?.("first");
        if (reach === "browser") control.onBrowserOpened?.();
        else await new Promise<void>(() => {});
      },
    );
  });

const renderButton = () => {
  const onCancel = vi.fn((name: string) => cancelSignIn(name));
  render(<CancelSignInButton serverName="mail" onCancel={onCancel} />);
  return onCancel;
};

describe("CancelSignInButton", () => {
  it.each(["opening", "browser"] as const)(
    "cancels a sign-in that is %s and then goes away",
    async (phase) => {
      const onCancel = renderButton();
      expect(screen.queryByRole("button")).toBeNull();
      await signIn({}, phase);
      fireEvent.click(
        screen.getByRole("button", { name: "Cancel connecting to mail" }),
      );
      expect(onCancel).toHaveBeenCalledExactlyOnceWith("mail");
      expect(screen.queryByRole("button")).toBeNull();
    },
  );

  it("stays hidden for a connect that has not reached its sign-in", async () => {
    renderButton();
    await signIn({}, "connecting");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("goes away once the answer is being exchanged", async () => {
    renderButton();
    await signIn();
    act(() => void finishSignIn("first"));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("stays hidden while an account is added to a connected server", async () => {
    renderButton();
    await signIn({ keepsConnection: true });
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("stays hidden for a sign-in another tab started", () => {
    localStorage.setItem(
      "mcp-active-sign-ins",
      JSON.stringify([
        {
          claimId: "other",
          tabId: "other-tab",
          projectId: null,
          serverName: "mail",
          phase: "browser",
          keepsConnection: false,
          startedAt: Date.now(),
          expiresAt: Date.now() + 60_000,
        },
      ]),
    );
    renderButton();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

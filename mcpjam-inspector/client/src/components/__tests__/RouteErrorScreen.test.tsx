import React from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import type { ElectronAPI, UpdateStatus } from "@/types/electron";

const { reportCaught, signInMock, track, captureAppSignInReturnPath } =
  vi.hoisted(() => ({
    reportCaught: vi.fn(),
    signInMock: vi.fn(),
    track: vi.fn(),
    captureAppSignInReturnPath: vi.fn(),
  }));
// Only the reporting module is stubbed. `isAuthorizationRefusal` lives in its
// own module and is left REAL on purpose: the whole point of BB-250 is that the
// screen and the error sinks agree about what counts as a refusal, and a stub
// here would let them drift and still pass.
vi.mock("@/lib/error-reporting", () => ({
  reportCaught,
  reportBoundaryError: vi.fn(),
}));

// Mutable so each test can pick the viewer: signed in, signed out, or still
// resolving. Same shape as `login-initiation-route.test.tsx`.
let authState: { user: unknown; isLoading: boolean } = {
  user: { id: "user_1" },
  isLoading: false,
};
vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ ...authState, signIn: signInMock }),
}));

// Analytics goes through lib/analytics.ts#track (the ratchet forbids raw
// posthog.capture in components); mock it to assert the surface tag.
vi.mock("@/lib/analytics", () => ({ track }));
vi.mock("@/lib/app-signin-return-path", () => ({
  captureAppSignInReturnPath,
}));
vi.mock("@/lib/permalink-signin-return", () => ({
  permalinkSignInOptions: () => ({ state: "permalink" }),
}));

import { ConvexError } from "convex/values";
import { RouteErrorScreen } from "../RouteErrorScreen";

function renderRouteThrowing(thrown: unknown) {
  function Route(): React.ReactElement {
    throw thrown;
  }
  const router = createMemoryRouter(
    [
      {
        path: "/",
        element: <Route />,
        errorElement: <RouteErrorScreen />,
      },
    ],
    { initialEntries: ["/"] },
  );
  return render(<RouterProvider router={router} />);
}

function renderCrashingRoute() {
  return renderRouteThrowing(new Error("route exploded"));
}

function desktopUpdater(initial: UpdateStatus) {
  const update = {
    getUpdateStatus: vi.fn(async () => initial),
    onUpdateStatus: vi.fn<ElectronAPI["update"]["onUpdateStatus"]>(),
    onUpdateError: vi.fn(),
    removeUpdateStatusListener: vi.fn(),
    removeUpdateErrorListener: vi.fn(),
    restartAndInstall: vi.fn(),
    retryDownload: vi.fn(),
    relaunchToRetry: vi.fn(),
  } satisfies ElectronAPI["update"];
  vi.stubGlobal("isElectron", true);
  vi.stubGlobal("electronAPI", { update });
  return update;
}

/**
 * What `requireProjectRole` raises once it reaches the browser: Convex
 * reconstructs the `ConvexError` on the client from its `data` payload.
 */
function membershipRefusal() {
  return new ConvexError({
    kind: "forbidden",
    message: "Not a member of this project",
  });
}

describe("RouteErrorScreen", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    reportCaught.mockReset();
    signInMock.mockReset();
    track.mockReset();
    captureAppSignInReturnPath.mockReset();
    // Default viewer is SIGNED IN, so the existing membership-refusal tests
    // keep describing the member case.
    authState = { user: { id: "user_1" }, isLoading: false };
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
    vi.unstubAllGlobals();
  });

  it("renders instead of a blank page when a route throws", async () => {
    renderCrashingRoute();

    expect(await screen.findByTestId("route-error-screen")).toBeInTheDocument();
    expect(screen.getByText("route exploded")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Go home" })).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });

  it("keeps the desktop recovery actions available while the updater is idle", async () => {
    const update = desktopUpdater({ kind: "idle" });
    renderCrashingRoute();
    await screen.findByTestId("route-error-screen");

    expect(update.getUpdateStatus).toHaveBeenCalledOnce();
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });

  it("requests one install for an update downloaded before the crash", async () => {
    const update = desktopUpdater({ kind: "downloaded", version: "3.33.0" });
    renderCrashingRoute();

    const relaunch = await screen.findByRole("button", {
      name: "Relaunch to update",
    });
    expect(screen.getByRole("button", { name: "Reload" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Go home" })).toBeEnabled();
    fireEvent.click(relaunch);
    fireEvent.click(relaunch);
    expect(relaunch).toBeDisabled();
    expect(update.restartAndInstall).toHaveBeenCalledOnce();
  });

  it("enables relaunch when a download finishes on the error screen", async () => {
    const update = desktopUpdater({ kind: "pending", installRequested: false });
    const { unmount } = renderCrashingRoute();
    expect(
      await screen.findByRole("button", { name: "Downloading…" }),
    ).toBeDisabled();

    const announcement = screen.getByRole("status");
    expect(announcement).toBeEmptyDOMElement();
    expect(announcement).toHaveAttribute("aria-live", "polite");
    const [[notify]] = update.onUpdateStatus.mock.calls;
    act(() => notify({ kind: "downloaded", version: "3.33.0" }));
    expect(
      screen.getByRole("button", { name: "Relaunch to update" }),
    ).toBeEnabled();
    expect(announcement).toHaveTextContent("Update ready. Relaunch to update.");
    expect(update.restartAndInstall).not.toHaveBeenCalled();
    unmount();
    expect(update.removeUpdateStatusListener).toHaveBeenCalledOnce();
  });

  it("shows update failure instructions even when the app shell is gone", async () => {
    desktopUpdater({
      kind: "failed",
      attemptId: "test",
      reason: "updater_error",
      action: "instructions",
    });
    renderCrashingRoute();

    fireEvent.click(
      await screen.findByRole("button", { name: "Show recovery steps" }),
    );
    expect(
      await screen.findByText(
        "Update failed. Quit MCPJam completely, then open it again.",
      ),
    ).toBeInTheDocument();
  });

  it.each([true, false])(
    "skips updates on access refusals (signed in: %s)",
    async (signedIn) => {
      const update = desktopUpdater({ kind: "downloaded", version: "3.33.0" });
      if (!signedIn) authState = { user: null, isLoading: false };
      renderRouteThrowing(membershipRefusal());
      await screen.findByRole("button", { name: "Go home" });
      expect(update.getUpdateStatus).not.toHaveBeenCalled();
    },
  );

  it("reports the route error exactly once", async () => {
    renderCrashingRoute();
    await screen.findByTestId("route-error-screen");

    expect(reportCaught).toHaveBeenCalledTimes(1);
    expect(reportCaught).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ source: "route_error_element" }),
    );
  });

  it.each([
    "Failed to fetch dynamically imported module: https://app.mcpjam.com/assets/trace-timeline-old.js",
    "error loading dynamically imported module: https://app.mcpjam.com/assets/trace-timeline-old.js",
  ])("offers a page refresh without a toaster: %s", async (message) => {
    const error = new TypeError(message);
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    renderRouteThrowing(error);

    expect(
      await screen.findByRole("heading", { name: "Please refresh the page" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Something didn’t load. Refresh to try again."),
    ).toBeInTheDocument();
    expect(screen.queryByText(message)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reportCaught).toHaveBeenCalledTimes(1);
    expect(reportCaught).toHaveBeenCalledWith(
      error,
      expect.objectContaining({ source: "route_error_element" }),
    );
  });

  describe("membership refusals (BB-250)", () => {
    it("renders the access-denied screen, not the crash screen", async () => {
      renderRouteThrowing(membershipRefusal());

      expect(
        await screen.findByTestId("route-access-denied-screen"),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("route-error-screen"),
      ).not.toBeInTheDocument();
      expect(
        screen.getByText("You don't have access to this"),
      ).toBeInTheDocument();
    });

    it("never shows the raw refusal or a stack trace to the user", async () => {
      renderRouteThrowing(membershipRefusal());
      await screen.findByTestId("route-access-denied-screen");

      // The literal backend prose and the serialized payload both stay off
      // screen. This is the screenshot on the ticket: a file path and a line
      // number rendered as user-facing copy.
      expect(
        screen.queryByText(/Not a member of this project/),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/authorization\.ts/)).not.toBeInTheDocument();
      expect(screen.queryByText(/Server Error/)).not.toBeInTheDocument();
    });

    it("does not confirm that the resource exists", async () => {
      renderRouteThrowing(membershipRefusal());
      await screen.findByTestId("route-access-denied-screen");

      // The backend gives ONE opaque answer for "missing" and "not yours" so a
      // probe cannot enumerate ids. Copy that asserted the thing exists would
      // hand that oracle back, so the disjunction is load-bearing.
      expect(screen.getByText(/or it no longer exists/i)).toBeInTheDocument();
    });

    it("offers no Reload, since the answer will not change", async () => {
      renderRouteThrowing(membershipRefusal());
      await screen.findByTestId("route-access-denied-screen");

      expect(
        screen.queryByRole("button", { name: "Reload" }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Go home" }),
      ).toBeInTheDocument();
    });

    it("does not report the refusal to the error sinks", async () => {
      renderRouteThrowing(membershipRefusal());
      await screen.findByTestId("route-access-denied-screen");

      expect(reportCaught).not.toHaveBeenCalled();
    });

    it("offers sign-in, not an invite, to a SIGNED-OUT visitor", async () => {
      // `requireUserActor` already raises `kind: 'forbidden'` for a guest on
      // `main` today, so an unauthenticated visitor lands on this screen with
      // or without the backend PR. Telling them to ask for an invite is wrong
      // advice: they may already be a member and one sign-in away.
      authState = { user: null, isLoading: false };
      renderRouteThrowing(
        new ConvexError({
          kind: "forbidden",
          message: "Authenticated user required",
        }),
      );

      expect(
        await screen.findByTestId("route-signin-required-screen"),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("route-access-denied-screen"),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(/ask them to invite you/i),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Sign in" }),
      ).toBeInTheDocument();
    });

    it("routes a signed-out visitor through the normal return-path sign-in", async () => {
      authState = { user: null, isLoading: false };
      renderRouteThrowing(membershipRefusal());
      await screen.findByTestId("route-signin-required-screen");

      screen.getByRole("button", { name: "Sign in" }).click();

      // The copy promises they come straight back here, so the return path has
      // to be captured before the redirect — same wiring as the header control.
      expect(captureAppSignInReturnPath).toHaveBeenCalled();
      expect(signInMock).toHaveBeenCalledWith({ state: "permalink" });
      expect(track).toHaveBeenCalledWith("login_button_clicked", {
        location: "route_error_refusal",
      });
    });

    it("says nothing about the resource to a signed-out visitor either", async () => {
      // The split must not leak what the opaque membership copy protects.
      authState = { user: null, isLoading: false };
      renderRouteThrowing(membershipRefusal());
      await screen.findByTestId("route-signin-required-screen");

      expect(
        screen.queryByText(/Not a member of this project/),
      ).not.toBeInTheDocument();
      expect(screen.queryByText(/project/i)).not.toBeInTheDocument();
    });

    it("keeps the member copy while auth is still resolving", async () => {
      // AuthKit reports no user mid-resolution. Showing a signed-in member a
      // sign-in button is the worse of the two wrong answers, so `isLoading`
      // counts as "not yet signed out".
      authState = { user: null, isLoading: true };
      renderRouteThrowing(membershipRefusal());

      expect(
        await screen.findByTestId("route-access-denied-screen"),
      ).toBeInTheDocument();
      expect(
        screen.queryByTestId("route-signin-required-screen"),
      ).not.toBeInTheDocument();
    });

    it("does not report the guest refusal either", async () => {
      authState = { user: null, isLoading: false };
      renderRouteThrowing(
        new ConvexError({
          kind: "forbidden",
          message: "Authenticated user required",
        }),
      );
      await screen.findByTestId("route-signin-required-screen");

      expect(reportCaught).not.toHaveBeenCalled();
    });

    it("still crashes loudly for a ConvexError that is NOT a refusal", async () => {
      // The gate is narrow on purpose: an untagged `ConvexError` is a fault and
      // must keep paging. A fix that quieted every `ConvexError` would hide
      // real bugs behind a friendly screen.
      renderRouteThrowing(new ConvexError({ message: "genuinely broken" }));

      expect(
        await screen.findByTestId("route-error-screen"),
      ).toBeInTheDocument();
      expect(reportCaught).toHaveBeenCalledTimes(1);
    });
  });
});

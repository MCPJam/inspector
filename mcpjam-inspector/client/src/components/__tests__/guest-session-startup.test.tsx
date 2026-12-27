import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getOrCreateGuestSessionOrThrow } from "@/lib/guest-session";
import {
  resetStartupStatusForTests,
  StartupStatusTracker,
} from "@/lib/startup-status";
import { useSessionRefreshStore } from "@/stores/session-refresh-store";
import { AuthRecoveryBoundary } from "../AuthRecoveryBoundary";

vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: false }),
}));
vi.mock("@/hooks/use-inspector-auth", () => ({
  useInspectorAuth: () => ({ user: null, isLoading: false }),
}));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("@/lib/error-reporting", () => ({ reportCaught: vi.fn() }));
vi.mock("@/lib/PosthogUtils", () => ({ detectPlatform: () => "web" }));

function renderStartup() {
  render(
    <>
      <StartupStatusTracker />
      <AuthRecoveryBoundary>Protected app</AuthRecoveryBoundary>
    </>,
  );
}

describe("signed-out startup", () => {
  afterEach(() => {
    cleanup();
    if (vi.isFakeTimers()) {
      vi.runOnlyPendingTimers();
      vi.useRealTimers();
    }
    resetStartupStatusForTests();
    useSessionRefreshStore.setState({ status: "idle", kind: null });
  });

  it("keeps Retry primary for a transient guest failure", () => {
    useSessionRefreshStore.setState({ status: "failed", kind: "transient" });
    renderStartup();
    expect(
      screen.getByText("Could not start a guest session"),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button")[0]).toHaveAccessibleName("Retry");
    expect(screen.queryByText("Protected app")).toBeNull();
  });

  it.each([
    [403, "Guest access is off"],
    [429, "Guest session limit reached"],
  ] as const)(
    "offers Sign in instead of Retry for %s: %s",
    async (status, title) => {
      vi.useFakeTimers();
      renderStartup();
      expect(screen.getByText("Loading")).toBeInTheDocument();
      vi.mocked(fetch).mockResolvedValueOnce(
        new Response(null, {
          status,
          headers:
            status === 403
              ? { "x-mcpjam-guest-refusal": "GUEST_ACCESS_DISABLED" }
              : { "Retry-After": "60" },
        }),
      );
      await act(async () => {
        await getOrCreateGuestSessionOrThrow();
      });
      expect(screen.getByText(title)).toBeInTheDocument();
      expect(screen.getAllByRole("button")[0]).toHaveAccessibleName("Sign in");
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(screen.queryByText("Protected app")).toBeNull();
    },
  );
});

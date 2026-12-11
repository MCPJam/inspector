import { getFunctionName, type FunctionReference } from "convex/server";
import { readSignupCampaign, withSignupCampaignClaim } from "@/lib/signup-campaign";
import { guestTabRecovery } from "@/lib/auth/guest-tab-recovery";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEnsureDbUser } from "../useEnsureDbUser";
import {
  setTelemetryActor,
  setTelemetryCaptureContext,
  setTelemetryContentPolicy,
  setTelemetryIdentity,
} from "@/lib/telemetry-context";
import { setSessionPrivacy } from "@/lib/session-privacy";

const mockState = vi.hoisted(() => ({
  actorKey: "guest-1" as string | null,
  auth: {
    user: null as {
      id: string;
      email?: string;
      firstName?: string | null;
      lastName?: string | null;
    } | null,
  },
  convexAuth: {
    isAuthenticated: true,
    isLoading: false,
  },
  ensureCampaign: vi.fn(),
  ensureUser: vi.fn().mockResolvedValue(undefined),
  getGuestPromotionProof: vi.fn().mockResolvedValue(null),
  revokeGuestSessionAndCookie: vi.fn().mockResolvedValue(false),
  getExistingGuestId: vi.fn().mockResolvedValue(null as string | null),
  isGuestActivated: vi.fn().mockReturnValue(false),
  getActivatedGuestId: vi.fn().mockReturnValue(null as string | null),
  clearGuestActivation: vi.fn(),
  sentrySetUser: vi.fn(),
  sentrySetTag: vi.fn(),
  posthog: null as {
    is_capturing?: () => boolean;
    get_property?: (key: string) => unknown;
    get_distinct_id?: () => string;
  } | null,
}));

vi.mock("convex/react", () => ({
  useConvexAuth: () => mockState.convexAuth,
  useMutation: (ref: FunctionReference<"mutation">) =>
    getFunctionName(ref) === "users:ensureUserWithOutcome" ? mockState.ensureCampaign : mockState.ensureUser,
}));

vi.mock("posthog-js/react", () => ({
  usePostHog: () => mockState.posthog,
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => mockState.auth,
}));

vi.mock("@/hooks/use-actor-key", () => ({
  useActorKey: () => mockState.actorKey,
}));

vi.mock("@/lib/guest-session", () => ({
  getGuestPromotionProof: mockState.getGuestPromotionProof,
  revokeGuestSessionAndCookie: mockState.revokeGuestSessionAndCookie,
  getExistingGuestId: mockState.getExistingGuestId,
  isGuestActivated: mockState.isGuestActivated,
  getActivatedGuestId: mockState.getActivatedGuestId,
  clearGuestActivation: mockState.clearGuestActivation,
}));

// `@/lib/sentry-identity` is deliberately NOT mocked: it is the module under
// test as much as the hook is, so these assertions run against the real
// mapping from actor to Sentry scope rather than a restatement of it.
vi.mock("@sentry/react", () => ({
  setUser: mockState.sentrySetUser,
  setTag: mockState.sentrySetTag,
}));

/** The backend has cleared this actor to be named (lib/telemetry-context). */
function grantNames(actorId: string) {
  setSessionPrivacy("full");
  setTelemetryCaptureContext({ projectIds: [], organizationIds: ["org-1"] });
  setTelemetryActor(actorId);
  setTelemetryContentPolicy(actorId, "full");
  setTelemetryIdentity(actorId, "full");
}

describe("useEnsureDbUser", () => {
  afterEach(() => {
    setTelemetryActor(null);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    setSessionPrivacy("pending");
    setTelemetryCaptureContext({ projectIds: [], organizationIds: [] });
    mockState.ensureUser.mockResolvedValue(undefined);
    mockState.getGuestPromotionProof.mockResolvedValue(null);
    mockState.revokeGuestSessionAndCookie.mockResolvedValue(false);
    mockState.getExistingGuestId.mockResolvedValue(null);
    mockState.isGuestActivated.mockReturnValue(false);
    mockState.getActivatedGuestId.mockReturnValue(null);
    mockState.actorKey = "guest-1";
    mockState.auth.user = null;
    mockState.convexAuth.isAuthenticated = true;
    mockState.convexAuth.isLoading = false;
    mockState.posthog = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("announces promotion before the mutation and completes after cookie retirement", async () => {
    mockState.auth.user = { id: "workos-1" };
    mockState.actorKey = "workos-1";
    mockState.getExistingGuestId.mockResolvedValue("guest-1");
    mockState.getActivatedGuestId.mockReturnValue("guest-1");
    mockState.isGuestActivated.mockReturnValue(true);
    mockState.getGuestPromotionProof.mockResolvedValue("proof");
    const finish = vi.fn();
    const begin = vi.spyOn(guestTabRecovery, "begin").mockReturnValue(finish);
    mockState.ensureUser.mockImplementation(async () => {
      expect(begin).toHaveBeenCalledWith("guest-1");
      expect(finish).not.toHaveBeenCalled();
    });
    mockState.revokeGuestSessionAndCookie.mockImplementation(async () => {
      expect(finish).not.toHaveBeenCalled();
      return true;
    });
    renderHook(() => useEnsureDbUser());
    await waitFor(() => expect(finish).toHaveBeenCalledExactlyOnceWith(true));
  });

  it("reports the user as ready only after ensureUser succeeds", async () => {
    let resolveEnsureUser: (() => void) | undefined;
    mockState.ensureUser.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveEnsureUser = resolve;
        })
    );

    const { result } = renderHook(() => useEnsureDbUser());

    expect(result.current.isUserReady).toBe(false);
    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledTimes(1);
    });
    expect(result.current.isUserReady).toBe(false);

    await act(async () => {
      resolveEnsureUser?.();
    });

    await waitFor(() => {
      expect(result.current.isUserReady).toBe(true);
    });
  });

  it("re-runs ensureUser when the guest actor key rotates", async () => {
    const { rerender } = renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledTimes(1);
    });

    mockState.actorKey = "guest-2";
    rerender();

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledTimes(2);
    });
  });

  it("waits for a guest actor key before ensuring the guest row", async () => {
    mockState.actorKey = null;
    const { rerender } = renderHook(() => useEnsureDbUser());

    expect(mockState.ensureUser).not.toHaveBeenCalled();

    mockState.actorKey = "guest-1";
    rerender();

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledTimes(1);
    });
  });

  it("identifies a signed-in user by id alone until the backend clears them", async () => {
    mockState.auth.user = {
      id: "workos-user-1",
      email: "someone@example.com",
      firstName: "Some",
      lastName: "One",
    };
    mockState.actorKey = "workos-user-1";
    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.sentrySetUser).toHaveBeenCalledWith({
        id: "workos-user-1",
      });
    });
    expect(mockState.sentrySetUser).not.toHaveBeenCalledWith(
      expect.objectContaining({ email: "someone@example.com" })
    );
  });

  it("identifies a signed-in user by email so Sentry issues name a person", async () => {
    grantNames("workos-user-1");
    mockState.auth.user = {
      id: "workos-user-1",
      email: "someone@example.com",
      firstName: "Some",
      lastName: "One",
    };
    mockState.actorKey = "workos-user-1";
    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.sentrySetUser).toHaveBeenCalledWith({
        id: "workos-user-1",
        email: "someone@example.com",
        username: "someone@example.com",
        name: "Some One",
      });
    });
    expect(mockState.sentrySetTag).toHaveBeenCalledWith(
      "actor_kind",
      "signedIn"
    );
  });

  it.each(["pending", "off"] as const)(
    "keeps identity grants id-only while capture is %s",
    async (privacy) => {
      setSessionPrivacy(privacy);
      setTelemetryActor("workos-user-1");
      setTelemetryIdentity("workos-user-1", "full");
      mockState.auth.user = { id: "workos-user-1", email: "someone@example.com" };
      mockState.actorKey = "workos-user-1";
      renderHook(() => useEnsureDbUser());
      await waitFor(() => {
        expect(mockState.sentrySetUser).toHaveBeenCalledWith({ id: "workos-user-1" });
      });
      expect(mockState.sentrySetUser).not.toHaveBeenCalledWith(
        expect.objectContaining({ email: "someone@example.com" }),
      );
    },
  );

  it.each([
    ["only a first name", { firstName: "Some", lastName: null }, "Some"],
    ["only a last name", { firstName: null, lastName: "One" }, "One"],
    ["a whitespace-only half", { firstName: "Some", lastName: "  " }, "Some"],
  ])("builds the display name from %s", async (_label, names, expected) => {
    grantNames("workos-user-1");
    mockState.auth.user = { id: "workos-user-1", ...names };
    mockState.actorKey = "workos-user-1";
    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.sentrySetUser).toHaveBeenCalledWith(
        expect.objectContaining({ name: expected })
      );
    });
  });

  it.each([
    ["both halves are null", { firstName: null, lastName: null }],
    ["both halves are empty", { firstName: "", lastName: "" }],
    ["AuthKit supplies neither", {}],
  ])("omits the name key entirely when %s", async (_label, names) => {
    // Omitted rather than empty: Sentry renders a user block from whatever
    // keys are present, and `name: ""` shows as a blank line where the email
    // would otherwise be.
    grantNames("workos-user-1");
    mockState.auth.user = {
      id: "workos-user-1",
      email: "someone@example.com",
      ...names,
    };
    mockState.actorKey = "workos-user-1";
    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.sentrySetUser).toHaveBeenCalledWith({
        id: "workos-user-1",
        email: "someone@example.com",
        username: "someone@example.com",
      });
    });
  });

  it("identifies the actor before ensureUser resolves", async () => {
    // The regression this pins: identity used to be set only after the
    // ensureUser round-trip, so anything that crashed during boot — or on a
    // session whose ensureUser never succeeded — reported anonymously.
    mockState.ensureUser.mockImplementation(() => new Promise<void>(() => {}));
    grantNames("workos-user-1");
    mockState.auth.user = { id: "workos-user-1", email: "someone@example.com" };
    mockState.actorKey = "workos-user-1";

    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.sentrySetUser).toHaveBeenCalledWith(
        expect.objectContaining({ email: "someone@example.com" })
      );
    });
    expect(mockState.ensureUser).toHaveBeenCalledTimes(1);
  });

  it("identifies guests on the same key PostHog uses", async () => {
    mockState.auth.user = null;
    mockState.actorKey = "guest-1";
    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.sentrySetUser).toHaveBeenCalledWith({ id: "guest-1" });
    });
    expect(mockState.sentrySetTag).toHaveBeenCalledWith("actor_kind", "guest");
  });

  it("drops the signed-in identity when WorkOS signs out but Convex remains guest-authenticated", async () => {
    mockState.auth.user = { id: "workos-user-1", email: "someone@example.com" };
    mockState.actorKey = "workos-user-1";
    const { rerender } = renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.sentrySetUser).toHaveBeenCalledWith(
        expect.objectContaining({ id: "workos-user-1" })
      );
    });

    mockState.sentrySetUser.mockClear();
    mockState.auth.user = null;
    mockState.actorKey = "guest-1";
    rerender();

    // The guest is identified rather than blanked, but the previous account's
    // email must not survive the switch — `setUser` replaces wholesale, and
    // this asserts the replacement rather than trusting it.
    await waitFor(() => {
      expect(mockState.sentrySetUser).toHaveBeenCalledWith({ id: "guest-1" });
    });
    expect(mockState.sentrySetUser).not.toHaveBeenCalledWith(
      expect.objectContaining({ email: "someone@example.com" })
    );
  });

  it("clears the scope entirely while the actor is still resolving", async () => {
    mockState.auth.user = null;
    mockState.actorKey = null;
    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.sentrySetUser).toHaveBeenCalledWith(null);
    });
  });

  it("does not re-run when AuthKit returns a new user object for the same id", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    const { rerender } = renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledTimes(1);
    });

    mockState.auth.user = { id: "workos-user-1" };
    rerender();

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockState.ensureUser).toHaveBeenCalledTimes(1);
  });

  it("shares an in-flight ensureUser call for the same identity", async () => {
    let resolveEnsureUser: (() => void) | undefined;
    mockState.ensureUser.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveEnsureUser = resolve;
        })
    );

    const { rerender } = renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledTimes(1);
    });

    const nextEnsureUser = vi.fn().mockResolvedValue(undefined);
    mockState.ensureUser = nextEnsureUser;
    rerender();

    await act(async () => {
      await Promise.resolve();
    });

    expect(nextEnsureUser).not.toHaveBeenCalled();

    await act(async () => {
      resolveEnsureUser?.();
    });
  });

  it("retries ensureUser on Convex write conflicts", async () => {
    mockState.ensureUser
      .mockRejectedValueOnce(
        new Error(
          'Documents read from or written to the "users" table changed while this mutation was being run'
        )
      )
      .mockResolvedValueOnce(undefined);

    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledTimes(2);
    });
  });

  it("abandons a pending retry when the identity changes", async () => {
    vi.useFakeTimers();
    mockState.ensureUser
      .mockRejectedValueOnce(
        new Error(
          'Documents read from or written to the "users" table changed while this mutation was being run'
        )
      )
      .mockResolvedValue(undefined);

    const { rerender } = renderHook(() => useEnsureDbUser());

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockState.ensureUser).toHaveBeenCalledTimes(1);

    mockState.actorKey = "guest-2";
    rerender();

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockState.ensureUser).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });

    expect(mockState.ensureUser).toHaveBeenCalledTimes(2);
  });

  it("revokes an incidental (unactivated) guest cookie on WorkOS auth without promoting", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    // A guest cookie exists (incidental document bootstrap) but was never
    // activated as a guest.
    mockState.getExistingGuestId.mockResolvedValue("guest-incidental");
    mockState.isGuestActivated.mockReturnValue(false);

    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledTimes(1);
    });

    // No promotion proof requested.
    expect(mockState.getGuestPromotionProof).not.toHaveBeenCalled();
    // ensureUser called WITHOUT guestProofJwt.
    expect(mockState.ensureUser).toHaveBeenCalledWith({});
    // Incidental cookie revoked.
    await waitFor(() => {
      expect(mockState.revokeGuestSessionAndCookie).toHaveBeenCalledTimes(1);
    });
  });

  it("promotes an activated guest on WorkOS auth", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.getExistingGuestId.mockResolvedValue("guest-activated");
    mockState.getActivatedGuestId.mockReturnValue("guest-activated");
    mockState.isGuestActivated.mockReturnValue(true);
    mockState.getGuestPromotionProof.mockResolvedValue("proof-jwt");
    mockState.revokeGuestSessionAndCookie.mockResolvedValue(true);

    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.getGuestPromotionProof).toHaveBeenCalledTimes(1);
    });
    // ensureUser called WITH the proof.
    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledWith({
        guestProofJwt: "proof-jwt",
      });
    });
    // Activated guests still revoke their cookie after a successful promote.
    await waitFor(() => {
      expect(mockState.revokeGuestSessionAndCookie).toHaveBeenCalledTimes(1);
    });
    // The marker goes with the cookie, so the next sign-in skips the lookup.
    expect(mockState.clearGuestActivation).toHaveBeenCalledExactlyOnceWith(
      "guest-activated",
    );
  });

  it("keeps the marker when the promoted guest's cookie revoke fails", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.getExistingGuestId.mockResolvedValue("guest-activated");
    mockState.getActivatedGuestId.mockReturnValue("guest-activated");
    mockState.isGuestActivated.mockReturnValue(true);
    mockState.getGuestPromotionProof.mockResolvedValue("proof-jwt");
    mockState.revokeGuestSessionAndCookie.mockResolvedValue(false);

    const { result } = renderHook(() => useEnsureDbUser());

    await waitFor(() => expect(result.current.isUserReady).toBe(true));
    expect(mockState.revokeGuestSessionAndCookie).toHaveBeenCalledTimes(1);
    expect(mockState.clearGuestActivation).not.toHaveBeenCalled();
  });

  it("clears the marker when the lookup finds no guest", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.getActivatedGuestId.mockReturnValue("guest-marked");
    mockState.getExistingGuestId.mockResolvedValue(null);

    const { result } = renderHook(() => useEnsureDbUser());

    await waitFor(() => expect(result.current.isUserReady).toBe(true));
    expect(mockState.clearGuestActivation).toHaveBeenCalledExactlyOnceWith(
      "guest-marked",
    );
    expect(mockState.getGuestPromotionProof).not.toHaveBeenCalled();
  });

  it("keeps the marker and still ensures the user when the lookup fails", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.getActivatedGuestId.mockReturnValue("guest-activated");
    mockState.getExistingGuestId.mockRejectedValue(new Error("lookup failed"));
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const { result } = renderHook(() => useEnsureDbUser());

    await waitFor(() => expect(result.current.isUserReady).toBe(true));
    expect(mockState.ensureUser).toHaveBeenCalledExactlyOnceWith({});
    expect(mockState.clearGuestActivation).not.toHaveBeenCalled();
    expect(mockState.revokeGuestSessionAndCookie).not.toHaveBeenCalled();
    expect(consoleWarn).toHaveBeenCalledWith(
      "[auth] guest lookup for promotion failed",
      expect.any(Error),
    );
    consoleWarn.mockRestore();
    consoleError.mockRestore();
  });

  it("revokes an unactivated cookie after ensureUser when the marker names another guest", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.getActivatedGuestId.mockReturnValue("guest-other");
    mockState.getExistingGuestId.mockResolvedValue("guest-incidental");
    mockState.isGuestActivated.mockReturnValue(false);

    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.revokeGuestSessionAndCookie).toHaveBeenCalledTimes(1);
    });
    expect(mockState.getGuestPromotionProof).not.toHaveBeenCalled();
    expect(mockState.ensureUser).toHaveBeenCalledExactlyOnceWith({});
    // Guest-other's cookie is gone, so its marker can never be used again.
    expect(mockState.clearGuestActivation).toHaveBeenCalledExactlyOnceWith(
      "guest-other",
    );
  });

  it("leaves the marker alone when the run is cancelled during the lookup", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.getActivatedGuestId.mockReturnValue("guest-marked");
    let resolveLookup: ((guestId: string | null) => void) | undefined;
    mockState.getExistingGuestId.mockImplementationOnce(
      () =>
        new Promise<string | null>((resolve) => {
          resolveLookup = resolve;
        }),
    );

    const { unmount } = renderHook(() => useEnsureDbUser());
    await waitFor(() => expect(resolveLookup).toBeDefined());

    unmount();
    await act(async () => {
      resolveLookup?.("guest-other-cookie");
    });

    expect(mockState.clearGuestActivation).not.toHaveBeenCalled();
    expect(mockState.ensureUser).not.toHaveBeenCalled();
  });

  it("clears the marker read before the lookup, not one written while it was pending", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.getActivatedGuestId.mockReturnValue("guest-gone");
    let resolveLookup: ((guestId: string | null) => void) | undefined;
    mockState.getExistingGuestId.mockImplementationOnce(
      () =>
        new Promise<string | null>((resolve) => {
          resolveLookup = resolve;
        }),
    );

    const { result } = renderHook(() => useEnsureDbUser());
    await waitFor(() => expect(resolveLookup).toBeDefined());

    // Another tab activates a new guest while the lookup is in flight.
    mockState.getActivatedGuestId.mockReturnValue("guest-new");
    await act(async () => {
      resolveLookup?.("guest-other-cookie");
    });

    await waitFor(() => expect(result.current.isUserReady).toBe(true));
    expect(mockState.clearGuestActivation).toHaveBeenCalledWith("guest-gone");
    expect(mockState.clearGuestActivation).not.toHaveBeenCalledWith(
      "guest-new",
    );
  });

  it("does not request a promotion proof or revoke when no guest cookie exists", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.getExistingGuestId.mockResolvedValue(null);

    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledTimes(1);
    });

    expect(mockState.getGuestPromotionProof).not.toHaveBeenCalled();
    expect(mockState.revokeGuestSessionAndCookie).not.toHaveBeenCalled();
    expect(mockState.ensureUser).toHaveBeenCalledWith({});
  });

  // INSPECTOR-CLIENT-2TM: on self-hosted Inspectors the guest lookup is a
  // proxied round trip that can take 10s or more, and it used to run before
  // ensureUser for every signed-in load.
  it("ensures a signed-in user without waiting on the guest lookup when no guest was activated", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    let resolveLookup: ((guestId: string | null) => void) | undefined;
    mockState.getExistingGuestId.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          resolveLookup = resolve;
        }),
    );

    const { result } = renderHook(() => useEnsureDbUser());

    await waitFor(() => expect(result.current.isUserReady).toBe(true));
    expect(mockState.ensureUser).toHaveBeenCalledWith({});
    expect(mockState.getGuestPromotionProof).not.toHaveBeenCalled();
    expect(mockState.revokeGuestSessionAndCookie).not.toHaveBeenCalled();

    // The incidental cookie the lookup finds is still revoked, afterwards.
    await act(async () => {
      resolveLookup?.("guest-incidental");
    });
    expect(mockState.revokeGuestSessionAndCookie).toHaveBeenCalledTimes(1);
  });

  it("does not revoke a guest that was activated while the deferred lookup was pending", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    let resolveLookup: ((guestId: string | null) => void) | undefined;
    mockState.getExistingGuestId.mockImplementation(
      () =>
        new Promise<string | null>((resolve) => {
          resolveLookup = resolve;
        }),
    );

    const { result } = renderHook(() => useEnsureDbUser());
    await waitFor(() => expect(result.current.isUserReady).toBe(true));

    mockState.isGuestActivated.mockImplementation(
      (guestId: string | null | undefined) => guestId === "guest-activated",
    );
    await act(async () => {
      resolveLookup?.("guest-activated");
    });
    expect(mockState.isGuestActivated).toHaveBeenCalledWith("guest-activated");
    expect(mockState.revokeGuestSessionAndCookie).not.toHaveBeenCalled();
  });

  function websiteVisit(expiresAt: number, label = "linkedin/fall_launch") {
    vi.stubGlobal("fetch", vi.fn(async () => ({
      status: 200, json: async () => ({ expiresAt, label, visitId: "11111111-1111-4111-8111-111111111111" }),
    })));
  }

  function campaignCookieJar() {
    let receipt = "";
    const write = vi.fn((value: string) => {
      receipt = value.split(";")[0];
    });
    const previous = Object.getOwnPropertyDescriptor(document, "cookie");
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: () => receipt,
      set: write,
    });
    return {
      write,
      restore() {
        if (previous) Object.defineProperty(document, "cookie", previous);
        else Reflect.deleteProperty(document, "cookie");
      },
    };
  }

  it.each([false, true])("acknowledges only the visit passed to the mutation (opt-out during signup: %s)", async (optOut) => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.posthog = { is_capturing: () => true };
    vi.stubGlobal("location", new URL("https://app.mcpjam.com/"));
    const expiresAt = Date.now() + 1_905_000; // Website clock is two minutes ahead.
    websiteVisit(expiresAt);
    const cookies = campaignCookieJar();
    mockState.ensureCampaign.mockImplementationOnce(async () => {
      if (optOut) mockState.posthog = { is_capturing: () => false };
      websiteVisit(expiresAt + 1000, "linkedin/winter_launch");
      return { userId: "user-row", campaignApplied: true };
    });
    try {
      const { result } = renderHook(() => useEnsureDbUser());
      await waitFor(() => expect(result.current.isUserReady).toBe(true));
      expect(mockState.ensureCampaign).toHaveBeenCalledWith({ signupCampaign: "linkedin/fall_launch", signupVisit: { expiresAt, visitId: "11111111-1111-4111-8111-111111111111" } });
      expect(document.cookie).toBe("__Host-mcpjam_signup_consumed=" + expiresAt);
      expect(await readSignupCampaign(() => true)).toMatchObject({label: "linkedin/winter_launch"});
      websiteVisit(expiresAt);
      expect(await readSignupCampaign(() => true)).toBeUndefined();
    } finally {
      cookies.restore();
      vi.unstubAllGlobals();
    }
  });

  it("attributes the newer visit if the campaign changes during handoff", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.posthog = { is_capturing: () => true };
    vi.stubGlobal("location", new URL("https://app.mcpjam.com/"));
    const expiresAt = Date.now() + 900_000;
    const first = { label: "linkedin/fall_launch", visitId: "11111111-1111-4111-8111-111111111111", expiresAt };
    const next = { label: "linkedin/winter_launch", visitId: "22222222-2222-4222-8222-222222222222", expiresAt: expiresAt + 1 };
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValue({ status: 200, json: async () => next })
      .mockResolvedValueOnce({ status: 200, json: async () => first })
      .mockResolvedValueOnce({ status: 200, json: async () => first }));
    const cookies = campaignCookieJar();
    try {
      const { result } = renderHook(() => useEnsureDbUser());
      await waitFor(() => expect(result.current.isUserReady).toBe(true));
      expect(mockState.ensureCampaign).toHaveBeenCalledWith({
        signupCampaign: next.label,
        signupVisit: { visitId: next.visitId, expiresAt: next.expiresAt },
      });
    } finally {
      cookies.restore();
      vi.unstubAllGlobals();
    }
  });

  it("lets a queued claim time out without running it after release", async () => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const first = withSignupCampaignClaim("visit", new AbortController().signal, () => pending);
    const controller = new AbortController();
    const claim = vi.fn();
    const second = withSignupCampaignClaim("visit", controller.signal, claim);
    controller.abort();
    expect(await second).toBe(false);
    release();
    expect(await first).toBe(true);
    expect(claim).not.toHaveBeenCalled();
  });

  it.each([true, false])("serializes overlapping account claims (first applied: %s)", async (campaignApplied) => {
    mockState.auth.user = { id: "first-account" };
    mockState.actorKey = "first-account";
    mockState.posthog = { is_capturing: () => true };
    vi.stubGlobal("location", new URL("https://app.mcpjam.com/"));
    websiteVisit(Date.now() + 900_000);
    const cookies = campaignCookieJar();
    let confirm!: () => void;
    mockState.ensureCampaign.mockImplementationOnce(
      () => new Promise((resolve) => { confirm = () => resolve({ campaignApplied }); }),
    );
    try {
      const first = renderHook(() => useEnsureDbUser());
      await waitFor(() => expect(mockState.ensureCampaign).toHaveBeenCalledTimes(1));
      first.unmount();
      mockState.auth.user = { id: "second-account" };
      mockState.actorKey = "second-account";
      const second = renderHook(() => useEnsureDbUser());
      await act(async () => {});
      expect(mockState.ensureCampaign).toHaveBeenCalledTimes(1);
      expect(mockState.ensureUser).not.toHaveBeenCalled();
      await act(async () => confirm());
      await waitFor(() => expect(second.result.current.isUserReady).toBe(true));
      expect(mockState.ensureCampaign).toHaveBeenCalledTimes(campaignApplied ? 1 : 2);
      expect(mockState.ensureUser).toHaveBeenCalledTimes(campaignApplied ? 1 : 0);
    } finally {
      cookies.restore();
      vi.unstubAllGlobals();
    }
  });

  it("uses only the configured staging origins and honors GPC before fetching", async () => {
    vi.stubGlobal("location", new URL("https://staging.mcpjam.com"));
    window.__MCP_RUNTIME_CONFIG__ = {signupCampaignAppOrigin: location.origin, signupCampaignWebsiteOrigins: "https://website-staging.mcpjam.com"};
    websiteVisit(Date.now() + 60_000);
    try {
      await readSignupCampaign(() => true);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(fetch).toHaveBeenCalledWith("https://website-staging.mcpjam.com/api/signup-campaign", expect.anything());
      vi.stubGlobal("navigator", {globalPrivacyControl:true});
      expect(await readSignupCampaign(() => true)).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      delete window.__MCP_RUNTIME_CONFIG__;
      vi.unstubAllGlobals();
    }
  });

  it.each(["revoked session", "returning user", "opt-out before retry", "unavailable mutation"])("retains the campaign after %s", async (scenario) => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    const capturing = vi.fn(() => true);
    mockState.posthog = { is_capturing: capturing };
    vi.stubGlobal("location", new URL("https://app.mcpjam.com/"));
    websiteVisit(Date.now() + 900_000);
    const cookies = campaignCookieJar();
    if (scenario === "unavailable mutation") {
      mockState.ensureCampaign.mockRejectedValueOnce(new Error("Could not find public function"));
    } else if (scenario === "revoked session") {
      mockState.ensureCampaign.mockResolvedValueOnce(null);
    } else if (scenario === "returning user") {
      mockState.ensureCampaign.mockResolvedValueOnce({ userId: "existing" });
    } else {
      mockState.ensureCampaign.mockImplementationOnce(async () => {
        capturing.mockReturnValue(false);
        throw new Error('Documents read from or written to the "users" table changed while this mutation was being run');
      });
    }
    try {
      const { result } = renderHook(() => useEnsureDbUser());
      await waitFor(() => expect(result.current.isUserReady).toBe(true));
      expect(mockState.ensureCampaign.mock.calls[0][0]).toMatchObject({ signupCampaign: "linkedin/fall_launch" });
      if (scenario === "opt-out before retry" || scenario === "unavailable mutation") {
        expect(mockState.ensureUser).toHaveBeenCalledWith({});
        expect(mockState.ensureCampaign).toHaveBeenCalledTimes(1);
      }
      expect(cookies.write).not.toHaveBeenCalled();
    } finally {
      cookies.restore();
      vi.unstubAllGlobals();
    }
  });

  it("sends posthogAnonDistinctId ($device_id) for WorkOS auth", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.posthog = {
      get_property: vi.fn((key: string) =>
        key === "$device_id" ? "device-abc" : undefined
      ),
      get_distinct_id: vi.fn(() => "distinct-abc"),
    };

    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledWith({
        posthogAnonDistinctId: "device-abc",
      });
    });
  });

  it("falls back to get_distinct_id() when $device_id is unavailable", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.posthog = {
      get_property: vi.fn(() => undefined),
      get_distinct_id: vi.fn(() => "distinct-abc"),
    };

    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledWith({
        posthogAnonDistinctId: "distinct-abc",
      });
    });
  });

  it("never sends posthogAnonDistinctId for guest identities", async () => {
    mockState.auth.user = null;
    mockState.actorKey = "guest-1";
    mockState.posthog = {
      get_property: vi.fn(() => "device-abc"),
      get_distinct_id: vi.fn(() => "distinct-abc"),
    };

    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledTimes(1);
    });
    expect(mockState.ensureUser).toHaveBeenCalledWith({});
  });

  it("still calls ensureUser when posthog is absent", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.posthog = null;

    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledWith({});
    });
  });

  it("still calls ensureUser when posthog getters throw", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.posthog = {
      get_property: vi.fn(() => {
        throw new Error("boom");
      }),
      get_distinct_id: vi.fn(() => {
        throw new Error("boom");
      }),
    };

    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledWith({});
    });
  });

  it("still falls back to get_distinct_id() when get_property throws (not just returns undefined)", async () => {
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.posthog = {
      get_property: vi.fn(() => {
        throw new Error("boom");
      }),
      get_distinct_id: vi.fn(() => "distinct-abc"),
    };

    renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledWith({
        posthogAnonDistinctId: "distinct-abc",
      });
    });
  });

  it("reports the failure immediately, before any recovery retry", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});
    mockState.ensureUser.mockRejectedValueOnce(new Error("boom"));

    const { result } = renderHook(() => useEnsureDbUser());

    await waitFor(() => {
      expect(mockState.ensureUser).toHaveBeenCalledTimes(1);
      expect(consoleError).toHaveBeenCalledWith(
        "[auth] ensureUser failed",
        expect.any(Error)
      );
    });
    expect(result.current.isUserReady).toBe(false);
    // Still "ensuring": App renders "Could not finish setup" as soon as this
    // clears for a user with no row, so a queued retry must keep it set.
    expect(result.current.isEnsuringUser).toBe(true);
  });

  it("keeps setup in progress until the retries are exhausted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers();
    mockState.ensureUser.mockRejectedValue(new Error("boom"));

    const { result } = renderHook(() => useEnsureDbUser());

    await act(async () => {
      await Promise.resolve();
    });

    // Across every gap between attempts, setup still reads as in progress.
    for (const delayMs of [1_000, 5_000, 15_000]) {
      expect(result.current.isEnsuringUser).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delayMs);
      });
    }

    // Budget spent: setup is genuinely finished and failed, so the error
    // screen is now the right thing to show.
    expect(mockState.ensureUser).toHaveBeenCalledTimes(4);
    expect(result.current.isEnsuringUser).toBe(false);
    expect(result.current.isUserReady).toBe(false);
  });

  // A failed run used to be terminal: nothing re-ran the effect, so every
  // readiness-gated query stayed skipped until the user reloaded the tab.
  it("recovers from a non-conflict failure on a spaced retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers();
    mockState.ensureUser
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(undefined);

    const { result } = renderHook(() => useEnsureDbUser());

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockState.ensureUser).toHaveBeenCalledTimes(1);
    expect(result.current.isUserReady).toBe(false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });

    expect(mockState.ensureUser).toHaveBeenCalledTimes(2);
    // `waitFor` polls on real timers, which never advance here — flush the
    // retry's own microtasks instead.
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.isUserReady).toBe(true);
  });

  it("revokes an incidental cookie when ensureUser fails for good", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers();
    mockState.auth.user = { id: "workos-user-1" };
    mockState.actorKey = "workos-user-1";
    mockState.getExistingGuestId.mockResolvedValue("guest-incidental");
    mockState.ensureUser.mockRejectedValue(new Error("boom"));

    renderHook(() => useEnsureDbUser());

    for (const delayMs of [0, 1_000, 5_000, 15_000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delayMs);
      });
      // Retries are still pending, so the cleanup waits for the outcome.
      if (delayMs < 15_000) {
        expect(mockState.revokeGuestSessionAndCookie).not.toHaveBeenCalled();
      }
    }
    expect(mockState.ensureUser).toHaveBeenCalledTimes(4);
    expect(mockState.revokeGuestSessionAndCookie).toHaveBeenCalledTimes(1);
  });

  it("gives up after the spaced retries are exhausted", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers();
    mockState.ensureUser.mockRejectedValue(new Error("boom"));

    renderHook(() => useEnsureDbUser());

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockState.ensureUser).toHaveBeenCalledTimes(1);

    // 1s, 5s, then 15s — four attempts in total.
    for (const delayMs of [1_000, 5_000, 15_000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delayMs);
      });
    }
    expect(mockState.ensureUser).toHaveBeenCalledTimes(4);

    // Budget spent: no further attempt, however long the tab stays open.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(mockState.ensureUser).toHaveBeenCalledTimes(4);
  });

  it("drops a pending recovery retry when the identity changes", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.useFakeTimers();
    mockState.ensureUser
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(undefined);

    const { rerender } = renderHook(() => useEnsureDbUser());

    await act(async () => {
      await Promise.resolve();
    });
    expect(mockState.ensureUser).toHaveBeenCalledTimes(1);

    // The new identity ensures itself right away; the queued retry for the
    // old one must not fire on top of it.
    mockState.actorKey = "guest-2";
    rerender();
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockState.ensureUser).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(mockState.ensureUser).toHaveBeenCalledTimes(2);
  });
});

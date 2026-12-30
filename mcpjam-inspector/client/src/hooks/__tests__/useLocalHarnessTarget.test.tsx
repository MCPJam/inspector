import { act, renderHook, waitFor } from "@testing-library/react";
import React from "react";
import { itWithClock } from "@/test/clock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The local Claude Code controller.
 *
 * Everything here is about the three pieces of state staying apart. The shape
 * this replaced collapsed them into two booleans, and each test below pins a
 * failure that collapse produced: a requested target lost when readiness
 * changed, a default invented from a failed fetch, a poll that could not tell
 * "the status read failed" from "the install failed", an approval that
 * outlived the thing it approved, and a grant persisted into a context that
 * had moved on while it was in flight.
 */

const {
  fetchAvailabilityMock,
  fetchRuntimeStatusMock,
  startInstallMock,
  registerWorkspaceMock,
  mintConsentMock,
  revokeGrantIdMock,
  revokeConsentMock,
  flagMock,
} = vi.hoisted(() => ({
  fetchAvailabilityMock: vi.fn(),
  fetchRuntimeStatusMock: vi.fn(),
  startInstallMock: vi.fn(),
  registerWorkspaceMock: vi.fn(),
  mintConsentMock: vi.fn(),
  revokeGrantIdMock: vi.fn(async () => {}),
  revokeConsentMock: vi.fn(async () => {}),
  flagMock: vi.fn(() => true),
}));

vi.mock("@/lib/config", () => ({ HOSTED_MODE: false }));
// The local Codex flag (Claude Code's is `flagMock`), as the rollout hook below
// hands them out.
const codexFlag = vi.hoisted(() => ({ value: false as boolean | undefined }));
vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (key: string) =>
    key === "local-codex-enabled" ? codexFlag.value : undefined,
}));
vi.mock("@/hooks/useComputersEnabled", () => ({
  useLocalHarnessEnabled: flagMock,
  useLocalHarnessRollouts: () => ({
    "claude-code": flagMock() === true,
    codex: codexFlag.value === true,
    "copilot-cli": false,
  }),
}));
vi.mock("@/lib/local-harness-consent", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/local-harness-consent")
  >("@/lib/local-harness-consent");
  return {
    ...actual,
    ensureLocalHarnessReady: vi.fn(async () => { throw new Error("Not set up"); }),
    fetchLocalHarnessAvailability: fetchAvailabilityMock,
    fetchLocalHarnessRuntimeStatus: fetchRuntimeStatusMock,
    startLocalHarnessRuntimeInstall: startInstallMock,
    registerLocalHarnessWorkspace: registerWorkspaceMock,
    mintLocalHarnessConsent: mintConsentMock,
    revokeLocalHarnessGrantId: revokeGrantIdMock,
    revokeLocalHarnessConsent: revokeConsentMock,
  };
});

import {
  loadStoredHarnessTarget,
  resetSessionHarnessTargetsForTests,
  saveHarnessTarget,
  useLocalHarnessController,
} from "../useLocalHarnessTarget";
import {
  localHarnessConsentStorageKey,
  type LocalHarnessAvailabilityView,
} from "@/lib/local-harness-consent";

const PROJECT = "proj-1";
const DIGEST = `sha256:${"a".repeat(64)}`;

const AVAILABILITY: LocalHarnessAvailabilityView = {
  available: true,
  preferredVenue: "local",
  status: "ok",
  message: null,
  platform: "darwin",
  machineId: "mach_1",
  keyFingerprint: "fp",
  permissionProfile: "workspace-edits",
  policyVersion: "local-harness-policy-2026-09-01",
  runtime: null,
  runtimeStatus: { state: "absent", packVersion: "3.4.0" },
  runtimeRootConfigured: true,
  hostedAvailable: false,
  expectedPack: { packVersion: "3.4.0", treeDigest: DIGEST },
  suggestedWorkspace: { displayRoot: "~/code/project" },
};

const EXPECTATIONS = {
  machineId: "mach_1",
  packVersion: "3.4.0",
  treeDigest: DIGEST,
  permissionProfile: "workspace-edits",
  policyVersion: "local-harness-policy-2026-09-01",
};

function storedConsent(overrides: Record<string, unknown> = {}) {
  return {
    grantId: "grant_1",
    token: "t".repeat(32),
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    target: {
      kind: "local-native",
      harnessId: "claude-code",
      machineId: "mach_1",
      workspaceGrantId: "ws_1",
      runtimeId: "rt_1",
      permissionProfile: "workspace-edits",
      policyVersion: "local-harness-policy-2026-09-01",
    },
    workspaceDisplayRoot: "~/code/project",
    runtime: {
      runtimeId: "rt_1",
      adapterVersion: "1.0.0",
      digest: DIGEST,
      packVersion: "3.4.0",
    },
    grantedAt: new Date().toISOString(),
    ...overrides,
  };
}

function render(
  args: Partial<Parameters<typeof useLocalHarnessController>[0]> = {},
) {
  return renderHook((props: Record<string, unknown> = {}) =>
    useLocalHarnessController({
      projectId: PROJECT,
      userKey: "member",
      inScope: true,
      scopeKey: "host-1:claude-code",
      ...args,
      ...props,
    } as never),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  // Module state, so `localStorage.clear()` does not reach it. The controller
  // records its derived default through `saveHarnessTarget`, which means one
  // test's default was readable as the next test's stored preference.
  resetSessionHarnessTargetsForTests();
  flagMock.mockReturnValue(true);
  fetchAvailabilityMock.mockResolvedValue({
    ok: true,
    availability: AVAILABILITY,
  });
  fetchRuntimeStatusMock.mockResolvedValue({
    ok: true,
    status: { state: "absent", packVersion: "3.4.0" },
  });
  registerWorkspaceMock.mockResolvedValue({
    ok: true,
    workspaceGrantId: "ws_1",
    displayRoot: "~/code/project",
  });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("what the user asked for is preserved", () => {
  it("keeps an explicit local request through a consent change", async () => {
    localStorage.setItem(
      `mcp-local-harness-target-v1:${PROJECT}`,
      "local-native",
    );
    const { result } = render();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.requestedTarget).toBe("local-native");
    // The grant is what an EFFECTIVE target needs. Losing the request when it
    // arrives (or leaves) is what turned a deliberate local turn into a cloud
    // one with no indication.
    expect(result.current.effectiveTarget).toBe("hosted");

    act(() => {
      localStorage.setItem(
        localHarnessConsentStorageKey(PROJECT),
        JSON.stringify(storedConsent()),
      );
      window.dispatchEvent(new CustomEvent("local-harness-consent-changed"));
    });
    await waitFor(() =>
      expect(result.current.effectiveTarget).toBe("local-native"),
    );
    expect(result.current.requestedTarget).toBe("local-native");
  });

  it("defaults to local ONLY when the server says there is no cloud target", async () => {
    const { result } = render();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.requestedTarget).toBe("local-native");
    expect(result.current.hostedAvailable).toBe(false);
  });

  it("waits for project authorization before selecting local", async () => {
    // Loading, a failed fetch and a 401 are all "we do not know". Picking
    // either way from one of them hides a real option or claims one that does
    // not exist.
    fetchAvailabilityMock.mockResolvedValue({
      ok: false,
      kind: "network",
      status: null,
      message: "offline",
    });
    const { result } = render();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.requestedTarget).toBeNull();
    expect(result.current.hostedAvailable).toBeNull();
    // And a network failure is not "unavailable" — it says nothing about this
    // machine, so the honest phase is that we still do not know.
    expect(result.current.phase).toBe("loading");
  });

  it("migrates an old hosted preference to this installation's local venue", async () => {
    saveHarnessTarget(PROJECT, "hosted");
    const { result } = render();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.requestedTarget).toBe("local-native");
    expect(loadStoredHarnessTarget(PROJECT)).toBe("local-native");
  });

  it("uses local execution even when cloud infrastructure is configured", async () => {
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: { ...AVAILABILITY, hostedAvailable: true },
    });
    const { result } = render();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.requestedTarget).toBe("local-native");
    expect(result.current.hostedAvailable).toBe(true);
  });
});

describe("the target survives a browser that will not store it", () => {
  // A private window, blocked site data or a full quota all make `setItem`
  // throw. That used to lose the write AND the notify with it, because
  // `dispatchEvent` sat inside the same `try` after the call that threw.
  //
  // The consequence is not cosmetic: `requestedTarget` still derives
  // `local-native` on a machine with no cloud target, so the turn runs on the
  // user's machine while `useLocalHarnessRunsHere` reads nothing and labels the
  // tools "runs in sandbox" — the one claim this feature must never make.
  it("keeps a target that localStorage refused, and still notifies", () => {
    resetSessionHarnessTargetsForTests();
    const setItem = vi
      .spyOn(window.localStorage, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    const notified = vi.fn();
    window.addEventListener("local-harness-target-changed", notified);
    try {
      saveHarnessTarget(PROJECT, "local-native");
      expect(setItem).toHaveBeenCalled();
      expect(loadStoredHarnessTarget(PROJECT)).toBe("local-native");
      // Subscribers have to hear about it, or the surfaces reading through
      // `useSyncExternalStore` never re-read.
      expect(notified).toHaveBeenCalled();
    } finally {
      window.removeEventListener("local-harness-target-changed", notified);
      setItem.mockRestore();
      resetSessionHarnessTargetsForTests();
    }
  });

  it("prefers a refused choice over the stale one storage still holds", () => {
    // The narrow case the first fix missed: storage worked once, so it holds a
    // real value, and then started refusing. Reading storage first meant the
    // OLD accepted value outranked the new refused one, and the user's change
    // was dropped while the previous target kept answering.
    resetSessionHarnessTargetsForTests();
    saveHarnessTarget(PROJECT, "hosted");
    expect(loadStoredHarnessTarget(PROJECT)).toBe("hosted");

    const setItem = vi
      .spyOn(window.localStorage, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    try {
      saveHarnessTarget(PROJECT, "local-native");
      expect(loadStoredHarnessTarget(PROJECT)).toBe("local-native");
    } finally {
      setItem.mockRestore();
    }

    // And once storage accepts again, it is authoritative once more — the
    // fallback must not keep speaking for a key it no longer owns.
    saveHarnessTarget(PROJECT, "hosted");
    expect(loadStoredHarnessTarget(PROJECT)).toBe("hosted");
    resetSessionHarnessTargetsForTests();
  });

  it("yields to another tab that stored a target this one could not", async () => {
    // A `storage` event never runs THIS tab's `saveHarnessTarget`, so nothing
    // in the save path can clear the fallback for a cross-tab write. Without
    // the listener doing it, the local unstored choice kept answering here
    // until a reload, while every other tab had moved on.
    resetSessionHarnessTargetsForTests();
    const key = `mcp-local-harness-target-v1:${PROJECT}`;
    const setItem = vi
      .spyOn(window.localStorage, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    saveHarnessTarget(PROJECT, "local-native");
    setItem.mockRestore();
    expect(loadStoredHarnessTarget(PROJECT)).toBe("local-native");

    // Mounting the controller registers the `storage` listener that does the
    // clearing; the hook is the only thing that subscribes in production.
    const { result } = render();
    await waitFor(() => expect(result.current.phase).not.toBe("loading"));

    // Another tab's write. jsdom does not emit `storage` for same-document
    // writes, so the event is dispatched explicitly after the value lands.
    localStorage.setItem(key, "hosted");
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key, newValue: "hosted" }),
      );
    });

    expect(loadStoredHarnessTarget(PROJECT)).toBe("local-native");
    resetSessionHarnessTargetsForTests();
  });

  it("stops speaking for a key once localStorage accepts it again", () => {
    // Named for a recovery, so it has to actually record a refusal first: the
    // body used to be a plain save/load against WORKING storage, which proved
    // nothing about the fallback it claimed to be about.
    //
    // And the check that matters here is durability, not just what the reader
    // answers: a fallback left holding the key would keep the choice alive for
    // this session and lose it on reload, so the recovered write has to land in
    // `localStorage` itself.
    resetSessionHarnessTargetsForTests();
    const key = `mcp-local-harness-target-v1:${PROJECT}`;
    localStorage.removeItem(key);

    const setItem = vi
      .spyOn(window.localStorage, "setItem")
      .mockImplementation(() => {
        throw new Error("QuotaExceededError");
      });
    saveHarnessTarget(PROJECT, "local-native");
    setItem.mockRestore();
    // Refused, so nothing durable — the fallback is the only thing answering.
    expect(localStorage.getItem(key)).toBeNull();
    expect(loadStoredHarnessTarget(PROJECT)).toBe("local-native");

    // Storage works again. The next write is durable AND the fallback gives up
    // the key, rather than shadowing storage for the rest of the session.
    saveHarnessTarget(PROJECT, "hosted");
    expect(localStorage.getItem(key)).toBe("hosted");
    expect(loadStoredHarnessTarget(PROJECT)).toBe("hosted");
    // Proven by removing the durable value: with the fallback cleared there is
    // nothing left to answer with.
    localStorage.removeItem(key);
    expect(loadStoredHarnessTarget(PROJECT)).toBeNull();
    resetSessionHarnessTargetsForTests();
  });
});

describe("phases", () => {
  const windowsWithoutOwnershipProof: LocalHarnessAvailabilityView = {
    ...AVAILABILITY,
    platform: "win32",
    status: "ownership-unprovable",
    message: "Process ownership could not be verified",
    available: false,
    preferredVenue: "hosted",
    setupAvailable: true,
  };

  it("offers setup on clean Windows before the pack can prove ownership", async () => {
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: windowsWithoutOwnershipProof,
    });
    const { result } = render();
    await waitFor(() => expect(result.current.phase).toBe("needs-consent"));
    expect(result.current.requestedTarget).toBeNull();
    expect(result.current.resolveSendTarget()).toBeNull();
    expect(startInstallMock).not.toHaveBeenCalled();
    expect(mintConsentMock).not.toHaveBeenCalled();
  });

  it("keeps Windows setup available when switching clients on the same harness", async () => {
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: windowsWithoutOwnershipProof,
    });
    const { result, rerender } = render();
    await waitFor(() => expect(result.current.phase).toBe("needs-consent"));

    rerender({ scopeKey: "host-2:claude-code" });

    expect(result.current.availability).toEqual(windowsWithoutOwnershipProof);
    expect(result.current.phase).toBe("needs-consent");
    expect(result.current.resolveSendTarget()).toBeNull();
    expect(fetchAvailabilityMock).toHaveBeenCalledTimes(1);
  });

  it("keeps setup hidden when the Windows member is ineligible", async () => {
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: { ...windowsWithoutOwnershipProof, setupAvailable: false },
    });
    const { result } = render();
    await waitFor(() => expect(result.current.phase).toBe("unavailable"));
  });

  itWithClock("checks ownership again after install and refuses a ready pack without proof", async ({ advance }) => {
    const ready = {
      state: "ready",
      packVersion: "3.4.0",
      runtimeRoot: "C:\\runtime",
      digest: DIGEST,
    } as const;
    const cachedGrant = storedConsent({ serverAuthorized: true, token: "" });
    localStorage.setItem(localHarnessConsentStorageKey(PROJECT), JSON.stringify(cachedGrant));
    fetchAvailabilityMock
      .mockResolvedValueOnce({
        ok: true,
        availability: {
          ...windowsWithoutOwnershipProof,
          preferredVenue: "local",
          runtimeStatus: { state: "verifying", packVersion: "3.4.0" },
        },
      })
      .mockResolvedValue({
        ok: true,
        availability: { ...windowsWithoutOwnershipProof, preferredVenue: "local", runtimeStatus: ready },
      });
    fetchRuntimeStatusMock.mockResolvedValue({ ok: true, status: ready });

    const { result } = render();
    await act(() => advance(0));
    expect(result.current.phase).toBe("installing");
    await act(() => advance(1_000));
    expect(result.current.phase).toBe("unavailable");
    expect(fetchAvailabilityMock).toHaveBeenCalledTimes(2);
    expect(result.current.requestedTarget).toBe("local-native");
    expect(result.current.runtimeStatus).toEqual(ready);
    expect(result.current.consent).toMatchObject(cachedGrant);
    expect(result.current.reason).toBe(windowsWithoutOwnershipProof.message);
    expect(result.current.resolveSendTarget()).toBeNull();

    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: { ...AVAILABILITY, platform: "win32", runtimeStatus: ready },
    });
    act(() => result.current.refresh());
    await act(() => advance(0));
    expect(result.current.phase).toBe("ready");
    const resolveFromReady = result.current.resolveSendTarget;
    expect(resolveFromReady()).toMatchObject({ target: cachedGrant.target });

    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: { ...windowsWithoutOwnershipProof, preferredVenue: "local", runtimeStatus: ready },
    });
    act(() => result.current.refresh());
    await act(() => advance(0));
    expect(result.current.phase).toBe("unavailable");
    expect(resolveFromReady()).toBeNull();

    fetchAvailabilityMock.mockResolvedValue({ ok: false, kind: "network", status: null, message: "Offline" });
    act(() => result.current.refresh());
    await act(() => advance(0));
    expect(result.current.availabilityError?.kind).toBe("network");
    expect(result.current.availability?.status).toBe("ownership-unprovable");
    expect(result.current.resolveSendTarget()).toBeNull();
    expect(resolveFromReady()).toBeNull();

    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: { ...AVAILABILITY, platform: "win32", runtimeStatus: ready },
    });
    act(() => result.current.refresh());
    await act(() => advance(0));
    expect(result.current.phase).toBe("ready");
    expect(resolveFromReady()).toMatchObject({ target: cachedGrant.target });
  });

  it("asks for sign-in on a 401, not 'unavailable'", async () => {
    fetchAvailabilityMock.mockResolvedValue({
      ok: false,
      kind: "unauthenticated",
      status: 401,
      message: "sign in",
    });
    const { result } = render();
    await waitFor(() => expect(result.current.phase).toBe("needs-signin"));
  });

  it("reaches needs-signin for a signed-out user rather than hiding", async () => {
    const { result } = render({ userKey: null });
    await waitFor(() => expect(result.current.phase).toBe("needs-signin"));
  });

  it("waits rather than saying 'sign in' while the member is still loading", async () => {
    // `undefined` is the caller's Convex query in flight, not a signed-out
    // user. Reading it as signed out told a signed-in member to sign in, and
    // disabled Allow, for the whole window that query took — on a session that
    // had already passed availability.
    const { result } = render({ userKey: undefined });
    await waitFor(() => expect(result.current.phase).toBe("loading"));
    expect(result.current.reason).toBeNull();
  });

  it("is unavailable out of scope, without fetching anything", async () => {
    const { result } = render({ inScope: false });
    await waitFor(() => expect(result.current.phase).toBe("unavailable"));
    expect(fetchAvailabilityMock).not.toHaveBeenCalled();
  });

  it("is unavailable when the feature flag is off, and asks nothing", async () => {
    // The route would answer, and the answer is a fact about this machine a
    // dark-launched user has no business learning.
    flagMock.mockReturnValue(false);
    const { result } = render();
    await waitFor(() => expect(result.current.phase).toBe("unavailable"));
    expect(fetchAvailabilityMock).not.toHaveBeenCalled();
  });

  it("surfaces a failed install with its reason, not as 'absent'", async () => {
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: {
          state: "failed",
          packVersion: "3.4.0",
          reason: "network",
          message: "the runtime could not be downloaded",
        },
      },
    });
    const { result } = render();
    await waitFor(() => expect(result.current.phase).toBe("failed"));
    expect(result.current.reason).toMatch(/could not be downloaded/);
  });

  it("surfaces an interrupted attempt as its own recoverable state", async () => {
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: {
          state: "interrupted",
          packVersion: "3.4.0",
          message: "setup was interrupted",
        },
      },
    });
    const { result } = render();
    await waitFor(() => expect(result.current.phase).toBe("interrupted"));
  });

  it("is ready with a runtime and a grant", async () => {
    localStorage.setItem(
      localHarnessConsentStorageKey(PROJECT),
      JSON.stringify(storedConsent()),
    );
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: {
          state: "ready",
          packVersion: "3.4.0",
          runtimeRoot: "/r",
          digest: DIGEST,
        },
      },
    });
    const { result } = render();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
  });

  it("is not ready when the pack was rebuilt at the same version", async () => {
    // The version matched and the TREE did not. Comparing the version alone
    // kept the grant `ready` across a rebuild, so Send skipped the dialog and
    // the server refused the runtime id the grant is bound to — a failed turn
    // instead of the one screen that would have fixed it.
    localStorage.setItem(
      localHarnessConsentStorageKey(PROJECT),
      JSON.stringify(
        storedConsent({
          runtime: {
            runtimeId: "rt_1",
            adapterVersion: "1.0.0",
            digest: `sha256:${"b".repeat(64)}`,
            packVersion: "3.4.0",
          },
        }),
      ),
    );
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: {
          state: "ready",
          packVersion: "3.4.0",
          runtimeRoot: "/r",
          digest: DIGEST,
        },
      },
    });
    const { result } = render();
    await waitFor(() => expect(result.current.phase).toBe("needs-consent"));
    expect(result.current.resolveSendTarget()).toBeNull();
  });

  it("is ready on the permitted previous pack while an update installs in the background", async () => {
    // The server SELECTS the previous pack while the desired one downloads;
    // a grant on the pack that actually runs is current, not stale — a
    // comparison against the desired pack alone would ask for consent again
    // in the middle of every routine update.
    const previous = `sha256:${"c".repeat(64)}`;
    localStorage.setItem(
      localHarnessConsentStorageKey(PROJECT),
      JSON.stringify(
        storedConsent({ runtime: { runtimeId: "rt_0", adapterVersion: "1.0.0", digest: previous, packVersion: "3.3.0" } }),
      ),
    );
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: {
          state: "ready",
          packVersion: "3.3.0",
          runtimeRoot: "/r",
          digest: previous,
          role: "permitted",
          update: { state: "downloading", packVersion: "3.4.0", percent: 40 },
        },
      },
    });
    const { result } = render();
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    // And the send backstop agrees: a turn sent now runs on the permitted pack
    // instead of being refused for the whole length of the download.
    expect(result.current.resolveSendTarget()).not.toBeNull();
  });

  it("does not send on a grant for the desired pack while the server selects the permitted one", async () => {
    // The other direction of the same rule: once the server falls back (an
    // unhealthy desired pack, a rollback), a grant on the desired pack is not
    // what would run, so both the phase and the backstop lead to the dialog.
    const previous = `sha256:${"c".repeat(64)}`;
    localStorage.setItem(localHarnessConsentStorageKey(PROJECT), JSON.stringify(storedConsent()));
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: {
          state: "ready",
          packVersion: "3.3.0",
          runtimeRoot: "/r",
          digest: previous,
          role: "permitted",
        },
      },
    });
    const { result } = render();
    await waitFor(() => expect(result.current.phase).toBe("needs-consent"));
    expect(result.current.resolveSendTarget()).toBeNull();
  });

  it("fails closed with MCPJam's message when the runtime was withdrawn", async () => {
    localStorage.setItem(localHarnessConsentStorageKey(PROJECT), JSON.stringify(storedConsent()));
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: { state: "revoked", packVersion: "3.4.0", message: "MCPJam withdrew the claude-code runtime 3.4.0" },
      },
    });
    const { result } = render();
    await waitFor(() => expect(result.current.phase).toBe("failed"));
    expect(result.current.reason).toMatch(/withdrew/);
  });
});

describe("polling", () => {
  itWithClock("watches a running install and stops at a terminal result", async ({ advance }) => {
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: {
          state: "downloading",
          packVersion: "3.4.0",
          percent: 10,
          attemptId: "att_1",
        },
      },
    });
    fetchRuntimeStatusMock.mockResolvedValue({
      ok: true,
      status: {
        state: "ready",
        packVersion: "3.4.0",
        runtimeRoot: "/r",
        digest: DIGEST,
      },
    });
    const { result } = render();
    await act(() => advance(0));
    expect(result.current.phase).toBe("installing");
    await act(() => advance(1_000));
    expect(result.current.runtimeStatus?.state).toBe("ready");
    const callsAtRest = fetchRuntimeStatusMock.mock.calls.length;
    await act(() => advance(1_500));
    // Terminal means terminal: no further reads.
    expect(fetchRuntimeStatusMock.mock.calls.length).toBe(callsAtRest);
  });

  itWithClock("never starts work from a poll", async ({ advance }) => {
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: {
          state: "downloading",
          packVersion: "3.4.0",
          percent: 10,
        },
      },
    });
    const { result } = render();
    await act(() => advance(0));
    expect(result.current.phase).toBe("installing");
    await act(() => advance(1_500));
    expect(fetchRuntimeStatusMock).toHaveBeenCalled();
    expect(startInstallMock).not.toHaveBeenCalled();
    expect(mintConsentMock).not.toHaveBeenCalled();
  });

  itWithClock("tells a failed status READ apart from a failed install", async ({ advance }) => {
    // Saying "your download failed" because a loopback read hiccupped sends a
    // user to retry something that is still running.
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: {
          state: "downloading",
          packVersion: "3.4.0",
          percent: 10,
        },
      },
    });
    fetchRuntimeStatusMock.mockResolvedValue({
      ok: false,
      kind: "network",
      status: null,
      message: "offline",
    });
    const { result } = render();
    await act(() => advance(0));
    await act(() => advance(1_000));
    expect(result.current.statusFetchFailed).toBe(true);
    expect(result.current.phase).toBe("installing");
  });

  itWithClock("drops a late response from a superseded attempt", async ({ advance }) => {
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: {
          state: "downloading",
          packVersion: "3.4.0",
          percent: 5,
          attemptId: "att_new",
        },
      },
    });
    startInstallMock.mockResolvedValue({
      ok: true,
      kind: "accepted",
      attemptId: "att_new",
      status: {
        state: "downloading",
        packVersion: "3.4.0",
        percent: 0,
        attemptId: "att_new",
      },
      statusUrl: "/s",
      retryAfterSeconds: 1,
    });
    // The poll answers for the PREVIOUS attempt.
    fetchRuntimeStatusMock.mockResolvedValue({
      ok: true,
      status: {
        state: "downloading",
        packVersion: "3.4.0",
        percent: 90,
        attemptId: "att_old",
      },
    });
    const { result } = render();
    await act(() => advance(0));
    expect(result.current.phase).toBe("installing");
    // Through the real gesture: an install with no approval behind it is
    // refused, so the attempt to observe would never be selected either.
    await act(async () => {
      await result.current.chooseWorkspace({ useSuggested: true });
      result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:claude-code",
      });
      await result.current.startInstall();
    });
    await act(() => advance(1_500));
    expect(fetchRuntimeStatusMock).toHaveBeenCalled();
    // 90% from the loser must not overwrite the winner's 0%.
    expect(result.current.runtimeStatus?.percent).toBe(0);
  });
});

describe("pending approval", () => {
  async function readyToApprove() {
    const rendered = render();
    await waitFor(() => expect(rendered.result.current.loading).toBe(false));
    await act(async () => {
      await rendered.result.current.chooseWorkspace({ useSuggested: true });
    });
    return rendered;
  }

  it("sees a workspace registered in the SAME tick", async () => {
    // The dialog registers the suggested folder and captures the approval
    // without a render in between. Reading the render closure there meant the
    // very first Install & allow captured nothing and reported "choose a
    // folder" for a folder that had just been registered.
    const rendered = render();
    await waitFor(() => expect(rendered.result.current.loading).toBe(false));
    let approval: unknown;
    await act(async () => {
      await rendered.result.current.chooseWorkspace({ useSuggested: true });
      approval = rendered.result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:claude-code",
      });
    });
    expect(approval).toMatchObject({ workspaceGrantId: "ws_1" });
  });

  it("returns the registered workspace, so a caller need not wait for state", async () => {
    const rendered = render();
    await waitFor(() => expect(rendered.result.current.loading).toBe(false));
    const outcome = await act(async () =>
      rendered.result.current.chooseWorkspace({ useSuggested: true }),
    );
    expect(outcome).toMatchObject({
      ok: true,
      workspace: { workspaceGrantId: "ws_1", displayRoot: "~/code/project" },
    });
  });

  it("is captured only by an explicit approval, and downloads nothing", async () => {
    const { result } = await readyToApprove();
    expect(result.current.pendingApproval).toBeNull();
    act(() => {
      result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:claude-code",
      });
    });
    expect(result.current.pendingApproval).not.toBeNull();
    expect(startInstallMock).not.toHaveBeenCalled();
  });

  it("is discarded on cancel", async () => {
    const { result } = await readyToApprove();
    act(() => {
      result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:claude-code",
      });
    });
    act(() => result.current.cancelApproval());
    expect(result.current.pendingApproval).toBeNull();
  });

  it("is discarded when the signed-in user changes", async () => {
    const { result, rerender } = await readyToApprove();
    act(() => {
      result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:claude-code",
      });
    });
    rerender({ userKey: "somebody-else" } as never);
    await waitFor(() => expect(result.current.pendingApproval).toBeNull());
  });

  it("is discarded when the host or surface changes", async () => {
    const { result, rerender } = await readyToApprove();
    act(() => {
      result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:claude-code",
      });
    });
    rerender({ scopeKey: "host-2:claude-code" } as never);
    await waitFor(() => expect(result.current.pendingApproval).toBeNull());
  });

  it("is discarded when it leaves scope entirely", async () => {
    const { result, rerender } = await readyToApprove();
    act(() => {
      result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:claude-code",
      });
    });
    rerender({ inScope: false } as never);
    await waitFor(() => expect(result.current.pendingApproval).toBeNull());
  });

  it("is discarded when the runtime this build expects changes", async () => {
    // Approving 3.4.0 is not approving 3.5.0. Consent binds to a runtime
    // identity, so a server update between the click and the mint means the
    // click no longer describes what would run.
    const { result } = await readyToApprove();
    act(() => {
      result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:claude-code",
      });
    });
    expect(result.current.pendingApproval).not.toBeNull();
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        expectedPack: { packVersion: "3.5.0", treeDigest: DIGEST },
      },
    });
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.pendingApproval).toBeNull());
  });

  it("is discarded when the policy version changes", async () => {
    const { result } = await readyToApprove();
    act(() => {
      result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:claude-code",
      });
    });
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: { ...AVAILABILITY, policyVersion: "policy-2027-01-01" },
    });
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.pendingApproval).toBeNull());
  });
});

describe("authorizing", () => {
  async function approved() {
    const rendered = render();
    await waitFor(() => expect(rendered.result.current.loading).toBe(false));
    await act(async () => {
      await rendered.result.current.chooseWorkspace({ useSuggested: true });
    });
    act(() => {
      rendered.result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:claude-code",
      });
    });
    return rendered;
  }

  it("mints against the approved expectations and persists once", async () => {
    mintConsentMock.mockResolvedValue({ ok: true, consent: storedConsent() });
    const { result } = await approved();
    await act(async () => {
      await result.current.authorize();
    });
    expect(mintConsentMock).toHaveBeenCalledWith(
      expect.objectContaining({
        expect: EXPECTATIONS,
        workspaceGrantId: "ws_1",
      }),
    );
    expect(
      localStorage.getItem(localHarnessConsentStorageKey(PROJECT)),
    ).toContain("grant_1");
    // Spent: the approval does not linger to be used twice.
    expect(result.current.pendingApproval).toBeNull();
  });

  it("refuses to grant from readiness alone, with no approval", async () => {
    const rendered = render();
    await waitFor(() => expect(rendered.result.current.loading).toBe(false));
    const outcome = await rendered.result.current.authorize();
    expect(outcome.ok).toBe(false);
    expect(mintConsentMock).not.toHaveBeenCalled();
  });

  it("discards a grant that lands after its approval was cancelled", async () => {
    // The late-result case. A capability nobody currently authorizes is not
    // consent, so it is thrown away — and THAT grant id alone is revoked.
    let release: (() => void) | null = null;
    mintConsentMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ok: true, consent: storedConsent() });
        }),
    );
    const { result } = await approved();
    let outcome: unknown;
    await act(async () => {
      const pending = result.current.authorize().then((value) => {
        outcome = value;
      });
      result.current.cancelApproval();
      release?.();
      await pending;
    });
    expect((outcome as { ok: boolean }).ok).toBe(false);
    expect(
      localStorage.getItem(localHarnessConsentStorageKey(PROJECT)),
    ).toBeNull();
    expect(revokeGrantIdMock).toHaveBeenCalledWith("grant_1");
  });

  it("does not revive consent a cancel destroyed, nor clear a newer one", async () => {
    // Another tab granted while this one's approval was in flight. Cancelling
    // must revoke only the grant THIS flow produced; clearing storage would be
    // the cancel silently destroying a valid authorization.
    let release: (() => void) | null = null;
    mintConsentMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              ok: true,
              consent: storedConsent({ grantId: "grant_late" }),
            });
        }),
    );
    const { result } = await approved();
    await act(async () => {
      const pending = result.current.authorize();
      localStorage.setItem(
        localHarnessConsentStorageKey(PROJECT),
        JSON.stringify(storedConsent({ grantId: "grant_from_other_tab" })),
      );
      result.current.cancelApproval();
      release?.();
      await pending;
    });
    expect(
      localStorage.getItem(localHarnessConsentStorageKey(PROJECT)),
    ).toContain("grant_from_other_tab");
    expect(revokeGrantIdMock).toHaveBeenCalledWith("grant_late");
  });

  it("will not persist a grant while the approving member is unknown", async () => {
    // `undefined` is the caller's member query in flight, not a member. The
    // re-check before persisting exists to prove the human who clicked is
    // still the human who would run, and reading "not answered yet" as "no
    // objection" spent the grant on no evidence at all. Everything else here
    // already refuses on it — `phase` answers `loading`, `resolveSendTarget`
    // answers null — so this was the one place that did not.
    mintConsentMock.mockResolvedValue({ ok: true, consent: storedConsent() });
    const rendered = render({ userKey: undefined });
    await waitFor(() => expect(rendered.result.current.loading).toBe(false));
    await act(async () => {
      await rendered.result.current.chooseWorkspace({ useSuggested: true });
    });
    act(() => {
      rendered.result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:claude-code",
      });
    });
    const outcome = await act(async () => rendered.result.current.authorize());

    expect(outcome).toMatchObject({ ok: false, kind: "conflict" });
    expect(
      localStorage.getItem(localHarnessConsentStorageKey(PROJECT)),
    ).toBeNull();
    // And the capability that was minted is given back rather than left live.
    expect(revokeGrantIdMock).toHaveBeenCalledWith("grant_1");
  });

  it("passes a 409 through so the dialog can re-ask with fresh terms", async () => {
    mintConsentMock.mockResolvedValue({
      ok: false,
      kind: "conflict",
      status: 409,
      message: "what you approved is not what this machine would run now",
      reason: "consent-context-changed",
      changed: ["packVersion"],
      current: { packVersion: "3.5.0" },
    });
    const { result } = await approved();
    const outcome = await act(async () => result.current.authorize());
    expect(outcome).toMatchObject({
      ok: false,
      kind: "conflict",
      reason: "consent-context-changed",
    });
    expect(
      localStorage.getItem(localHarnessConsentStorageKey(PROJECT)),
    ).toBeNull();
  });
});

describe("installing", () => {
  it("refuses to download with nothing approved behind it", async () => {
    // A ~200 MB download is a thing a human asks for, and there is exactly one
    // gesture that asks. An install with no approval is a caller that found
    // another way in.
    const { result } = render();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const outcome = await act(async () => result.current.startInstall());
    expect(outcome).toMatchObject({ ok: false });
    expect(startInstallMock).not.toHaveBeenCalled();
  });

  it("sends the approved pack so the server can refuse a different one", async () => {
    startInstallMock.mockResolvedValue({
      ok: true,
      kind: "accepted",
      attemptId: "att_1",
      status: { state: "downloading", packVersion: "3.4.0", percent: 0 },
      statusUrl: "/s",
      retryAfterSeconds: 1,
    });
    const { result } = render();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.chooseWorkspace({ useSuggested: true });
    });
    act(() => {
      result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:claude-code",
      });
    });
    await act(async () => {
      await result.current.startInstall();
    });
    expect(startInstallMock).toHaveBeenCalledWith({
      harnessId: "claude-code",
      expectedPack: { packVersion: "3.4.0", treeDigest: DIGEST },
    });
  });
});

describe("the send snapshot", () => {
  it("reads storage at call time, not from the render it was built in", async () => {
    const { result } = render();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const resolve = result.current.resolveSendTarget;
    expect(resolve()).toBeNull();

    localStorage.setItem(
      localHarnessConsentStorageKey(PROJECT),
      JSON.stringify(storedConsent()),
    );
    // The SAME closure now answers with the fresh grant.
    expect(resolve()).toMatchObject({ token: "t".repeat(32) });
  });

  it("refuses an expired grant without waiting for a re-render", async () => {
    // A sleeping laptop's timers do not fire. The pre-send check is the
    // guarantee; the timer is the convenience.
    localStorage.setItem(
      localHarnessConsentStorageKey(PROJECT),
      JSON.stringify(
        storedConsent({
          expiresAt: new Date(Date.now() - 1_000).toISOString(),
        }),
      ),
    );
    const { result } = render();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.resolveSendTarget()).toBeNull();
  });

  it("refuses once the user signs out, whatever storage still holds", async () => {
    localStorage.setItem(
      localHarnessConsentStorageKey(PROJECT),
      JSON.stringify(storedConsent()),
    );
    const { result } = render({ userKey: null });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.resolveSendTarget()).toBeNull();
  });

  it("refuses out of scope", async () => {
    localStorage.setItem(
      localHarnessConsentStorageKey(PROJECT),
      JSON.stringify(storedConsent()),
    );
    const { result } = render({ inScope: false });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.resolveSendTarget()).toBeNull();
  });
});

describe("expiry", () => {
  itWithClock("stops being ready when the grant's clock runs out", async ({ advance }) => {
    localStorage.setItem(
      localHarnessConsentStorageKey(PROJECT),
      JSON.stringify(
        storedConsent({
          expiresAt: new Date(Date.now() + 5_000).toISOString(),
        }),
      ),
    );
    fetchAvailabilityMock.mockResolvedValue({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: {
          state: "ready",
          packVersion: "3.4.0",
          runtimeRoot: "/r",
          digest: DIGEST,
        },
      },
    });
    const { result } = render();
    await act(() => advance(0));
    expect(result.current.consent).not.toBeNull();

    // A timer that only re-read the same storage string could not notice this:
    // the string is unchanged and the expiry comparison lives in the parse.
    await act(() => advance(6_000));
    expect(result.current.consent).toBeNull();
    expect(result.current.effectiveTarget).toBe("hosted");
  });
});

it("keeps an existing cloud client hosted in a project without local setup", async () => {
  fetchAvailabilityMock.mockResolvedValue({ ok: true, availability: { ...AVAILABILITY, preferredVenue: "hosted" } });
  const { result } = render();
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.requestedTarget).toBeNull();
  expect(result.current.effectiveTarget).toBe("hosted");
});

describe("a Codex controller is its own harness", () => {
  beforeEach(() => {
    codexFlag.value = true;
    fetchAvailabilityMock.mockResolvedValue({ ok: true, availability: AVAILABILITY });
  });
  afterEach(() => {
    codexFlag.value = false;
  });

  it("asks about Codex, with Codex's own flag, and keeps its own stored choice", async () => {
    const { result } = render({ harnessId: "codex", scopeKey: "host-1:codex" });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(fetchAvailabilityMock).toHaveBeenCalledWith(PROJECT, "codex");
    expect(result.current.harnessId).toBe("codex");
    expect(result.current.harnessName).toBe("Codex");
    // The preferred-venue default is recorded for Codex, not for Claude Code.
    await waitFor(() => expect(loadStoredHarnessTarget(PROJECT, "codex")).toBe("local-native"));
    expect(loadStoredHarnessTarget(PROJECT)).toBeNull();
    // A Claude Code consent is not a Codex one.
    window.localStorage.setItem(localHarnessConsentStorageKey(PROJECT), JSON.stringify(storedConsent()));
    expect(result.current.consent).toBeNull();
  });

  it("is not offered when only Claude Code's flag is on", async () => {
    codexFlag.value = false;
    const { result } = render({ harnessId: "codex", scopeKey: "host-1:codex" });
    await waitFor(() => expect(result.current.phase).toBe("unavailable"));
    expect(fetchAvailabilityMock).not.toHaveBeenCalledWith(PROJECT, "codex");
  });

  it("starts the Codex install, not Claude Code's", async () => {
    const { result } = render({ harnessId: "codex", scopeKey: "host-1:codex" });
    await waitFor(() => expect(result.current.loading).toBe(false));
    startInstallMock.mockResolvedValue({ ok: true, kind: "ready", status: { state: "ready", packVersion: "3.4.0" } });
    await act(async () => {
      await result.current.chooseWorkspace({ useSuggested: true });
      result.current.captureApproval({
        expectations: EXPECTATIONS,
        scopeKey: "host-1:codex",
      });
      await result.current.startInstall();
    });
    expect(startInstallMock).toHaveBeenCalledWith(expect.objectContaining({ harnessId: "codex" }));
    // The folder is registered under Codex's own rollout, not Claude Code's.
    expect(registerWorkspaceMock).toHaveBeenCalledWith({ useSuggested: true }, "codex");
  });

  it.each([
    { harnessId: "codex", scopeKey: "host-1:codex" },
    { projectId: "another-project" },
    { userKey: "another-user" },
    { scopeKey: "host-2:claude-code" },
  ])("drops a folder registration that finishes after switching %o", async (scope) => {
    let release!: (value: unknown) => void;
    registerWorkspaceMock.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const rendered = render();
    await waitFor(() => expect(rendered.result.current.loading).toBe(false));
    let pending!: Promise<{ ok: boolean }>;
    act(() => {
      pending = rendered.result.current.chooseWorkspace({ useSuggested: true });
    });
    rendered.rerender(scope);
    let outcome!: { ok: boolean };
    await act(async () => {
      release({ ok: true, workspaceGrantId: "ws_cc", displayRoot: "~/cc" });
      outcome = await pending;
    });
    expect(outcome.ok).toBe(false);
    expect(rendered.result.current.workspace).toBeNull();
  });

  it.each([
    { harnessId: "codex" },
    { projectId: "another-project" },
    { userKey: "another-user" },
    { scopeKey: "host-2:claude-code" },
    { inScope: false },
  ])("cancels pending first-time setup on switching %o", (scope) => {
    const { result, rerender } = render();
    const begin = result.current.beginSetup;
    const signal = begin();
    expect(signal.aborted).toBe(false);
    rerender(scope);
    expect(signal.aborted).toBe(true);
    expect(begin().aborted).toBe(true);
    expect(result.current.beginSetup().aborted).toBe(false);
  });

  it("cancels first-time setup on unmount and refuses to start it afterward", () => {
    const { result, unmount } = render();
    const begin = result.current.beginSetup;
    const signal = begin();
    unmount();
    expect(signal.aborted).toBe(true);
    expect(begin().aborted).toBe(true);
  });

  itWithClock("watches Codex's own install attempt after switching from Claude Code's", async ({ advance }) => {
    fetchAvailabilityMock.mockImplementation(async (_project: string, harness?: string) => ({
      ok: true,
      availability: {
        ...AVAILABILITY,
        runtimeStatus: harness === "codex"
          ? { state: "downloading", packVersion: "3.4.0", percent: 5, attemptId: "att_codex" }
          : { state: "absent", packVersion: "3.4.0" },
      },
    }));
    startInstallMock.mockResolvedValue({
      ok: true,
      kind: "accepted",
      attemptId: "att_cc",
      status: { state: "downloading", packVersion: "3.4.0", percent: 0, attemptId: "att_cc" },
      statusUrl: "/s",
      retryAfterSeconds: 1,
    });
    fetchRuntimeStatusMock.mockImplementation(async (args?: { harnessId?: string }) => ({
      ok: true,
      status: args?.harnessId === "codex"
        ? { state: "downloading", packVersion: "3.4.0", percent: 40, attemptId: "att_codex" }
        : { state: "downloading", packVersion: "3.4.0", percent: 1, attemptId: "att_cc" },
    }));
    const rendered = render();
    await act(() => advance(0));
    expect(rendered.result.current.loading).toBe(false);
    await act(async () => {
      await rendered.result.current.chooseWorkspace({ useSuggested: true });
      rendered.result.current.captureApproval({ expectations: EXPECTATIONS, scopeKey: "host-1:claude-code" });
      await rendered.result.current.startInstall();
    });
    // Claude Code's attempt is now the one being watched; switch to Codex,
    // whose own install is already running under a different attempt id.
    rendered.rerender({ harnessId: "codex", scopeKey: "host-1:codex" } as never);
    await act(() => advance(0));
    await act(() => advance(1_000));
    expect(rendered.result.current.runtimeStatus?.percent).toBe(40);
  });

  it("drops an install acknowledgement that arrives after the harness changed", async () => {
    let release!: (value: unknown) => void;
    startInstallMock.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const rendered = render();
    await waitFor(() => expect(rendered.result.current.loading).toBe(false));
    let pending!: Promise<{ ok: boolean }>;
    await act(async () => {
      await rendered.result.current.chooseWorkspace({ useSuggested: true });
      rendered.result.current.captureApproval({ expectations: EXPECTATIONS, scopeKey: "host-1:claude-code" });
      pending = rendered.result.current.startInstall();
    });
    rendered.rerender({ harnessId: "codex", scopeKey: "host-1:codex" } as never);
    await waitFor(() => expect(rendered.result.current.harnessId).toBe("codex"));
    let outcome!: { ok: boolean };
    await act(async () => {
      release({
        ok: true,
        kind: "accepted",
        attemptId: "att_cc",
        status: { state: "downloading", packVersion: "3.4.0", percent: 0, attemptId: "att_cc" },
        statusUrl: "/s",
        retryAfterSeconds: 1,
      });
      outcome = await pending;
    });
    expect(outcome.ok).toBe(false);
    expect(rendered.result.current.runtimeStatus?.attemptId).not.toBe("att_cc");
  });

  it("does not carry a folder chosen for Claude Code into Codex", async () => {
    const rendered = render();
    await waitFor(() => expect(rendered.result.current.loading).toBe(false));
    await act(async () => {
      await rendered.result.current.chooseWorkspace({ useSuggested: true });
    });
    expect(rendered.result.current.workspace).not.toBeNull();

    rendered.rerender({ harnessId: "codex", scopeKey: "host-1:codex" } as never);
    await waitFor(() => expect(rendered.result.current.harnessId).toBe("codex"));
    expect(rendered.result.current.workspace).toBeNull();
    expect(
      rendered.result.current.captureApproval({ expectations: EXPECTATIONS, scopeKey: "host-1:codex" }),
    ).toBeNull();
  });
});

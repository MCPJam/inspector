import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiFormCommitUnconfirmedError,
  claimHarnessSessionState,
  commitHarnessSessionState,
  getHarnessResumeEligibility,
  heartbeatHarnessSessionState,
  bindHarnessSessionTurn,
  sessionClaimConflictMessage,
  markUncommittedHarnessLaneUnknown,
  type HarnessOwnerRef,
  type HarnessResumePayload,
} from "../harness-session-state";
import {
  commitEvalHarnessTurnCheckpoint,
  EvalHarnessCheckpointCommitError,
} from "../eval-harness-continuity";
import { deadlineClockOf } from "../../run-supervisor/deadline";

const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_URL = process.env.CONVEX_HTTP_URL;
const OWNER: HarnessOwnerRef = {
  projectId: "p1",
  harnessId: "claude-code",
  ownerType: "direct-chat",
  chatSessionId: "c1",
};
const EVAL_OWNER: HarnessOwnerRef = {
  projectId: "p1",
  harnessId: "cursor",
  ownerType: "eval-case",
  evalIterationId: "iteration-1",
  evalExecutionAttemptId: "attempt-1",
  evalRunId: "run-1",
  evalHostConfigId: "host-config-1",
  evalSandboxRowId: "sandbox-row-1",
  evalSandboxId: "provider-sandbox-1",
  modelId: "cursor/auto",
};

beforeEach(() => {
  process.env.CONVEX_HTTP_URL = "https://convex.example.com";
});
afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  process.env.CONVEX_HTTP_URL = ORIGINAL_URL;
  vi.restoreAllMocks();
});

function mockFetch(impl: (url: string, init: RequestInit) => Response) {
  globalThis.fetch = vi.fn(async (url: any, init: any) =>
    impl(String(url), init as RequestInit),
  ) as unknown as typeof fetch;
}

describe("claimHarnessSessionState", () => {
  it("POSTs the owner + lease and parses the resumable state", async () => {
    let seenUrl = "";
    let body: any;
    mockFetch((url, init) => {
      seenUrl = url;
      body = JSON.parse(String(init.body));
      return Response.json({
        ok: true,
        state: {
          harnessSessionId: "h1",
          resumeState: { a: 1 },
          computerId: "comp",
        },
        stateVersion: 3,
        fingerprintChanged: false,
      });
    });
    const res = await claimHarnessSessionState({
      owner: OWNER,
      runtimeFingerprint: "fp",
      leaseId: "lease-1",
      leasedBy: "inst",
      leaseTtlMs: 300000,
      bearer: "tok",
    });
    expect(seenUrl).toBe(
      "https://convex.example.com/web/harness/session-state/claim",
    );
    expect(body).toMatchObject({
      projectId: "p1",
      // The harness id MUST be in the claim body — it's the lane-key dimension
      // that stops a Codex turn from resuming a Claude Code sidecar.
      harnessId: "claude-code",
      ownerType: "direct-chat",
      chatSessionId: "c1",
      leaseId: "lease-1",
      runtimeFingerprint: "fp",
    });
    expect(res).toEqual({
      ok: true,
      state: {
        harnessSessionId: "h1",
        resumeState: { a: 1 },
        computerId: "comp",
      },
      stateVersion: 3,
      fingerprintChanged: false,
    });
  });

  // Secure Guest Harness Enablement — the owner's executionScope is spread into
  // the claim body so the backend resolves the guest's own lane via
  // resolveExecutionAccess (rather than the member-only project-role gate).
  it("forwards the owner executionScope into the claim body when present", async () => {
    let body: any;
    mockFetch((_url, init) => {
      body = JSON.parse(String(init.body));
      return Response.json({ ok: true, state: null, stateVersion: 0 });
    });
    const scope = {
      kind: "swarm" as const,
      swarmId: "cb_1",
      accessVersion: 3,
      projectId: "p1",
      workspaceId: "ws_1",
    };
    await claimHarnessSessionState({
      owner: {
        projectId: "p1",
        harnessId: "claude-code",
        ownerType: "scenario-chat",
        chatSessionId: "c1",
        scenarioId: "cb_1",
        executionScope: scope,
      },
      runtimeFingerprint: "fp",
      leaseId: "lease-1",
      leasedBy: "inst",
      leaseTtlMs: 300000,
      bearer: "tok",
    });
    expect(body.executionScope).toEqual(scope);
    expect(body.scenarioId).toBe("cb_1");
  });

  it.each([
    [
      "harness_turn_in_progress",
      "This turn is still running. Wait for it to finish before sending another message.",
    ],
    [
      "harness_turn_result_unknown",
      "Couldn't confirm whether the previous turn's action completed. Start a new chat before trying it again.",
    ],
    [
      "harness_approval_expired",
      "This approval has ended. Send a new message to request the action again.",
    ],
  ])(
    "parses the %s HTTP 409 reason into distinct recovery copy",
    async (reason, copy) => {
    mockFetch(() =>
      new Response(JSON.stringify({ ok: false, error: reason }), {
        status: 409,
      }),
    );
    const res = await claimHarnessSessionState({
      owner: OWNER,
      runtimeFingerprint: "fp",
      leaseId: "l",
      leasedBy: "i",
      leaseTtlMs: 300000,
      bearer: "t",
    });
    expect(res).toEqual({ ok: false, status: 409, error: reason });
      expect(sessionClaimConflictMessage(res.ok ? undefined : res.error)).toBe(copy);
    },
  );
});

it("marks an unknown terminal result with request identity, not a receipt shortcut", async () => {
  let seenUrl = "";
  let body: Record<string, unknown> = {};
  mockFetch((url, init) => {
    seenUrl = url;
    body = JSON.parse(String(init.body));
    return Response.json({ ok: true });
  });
  const commit = {
    ownerType: "direct-chat" as const,
    chatSessionId: "c1",
    leaseId: "lease-1",
    expectedStateVersion: 2,
    harnessId: "claude-code" as const,
    harnessSessionId: "hs-1",
    resumeState: {},
    computerId: "computer-1",
    runtimeFingerprint: "fp",
  };
  await markUncommittedHarnessLaneUnknown({
    commit,
    projectId: "p1",
    requestId: "request-1",
    bearer: "tok",
  });
  expect(seenUrl).toBe(
    "https://convex.example.com/web/harness/session-state/unknown-result",
  );
  expect(body).toMatchObject({
    projectId: "p1",
    ownerType: "direct-chat",
    chatSessionId: "c1",
    harnessId: "claude-code",
    leaseId: "lease-1",
    requestId: "request-1",
  });
  expect(body).not.toHaveProperty("turnId");
  expect(commit).not.toHaveProperty("requestId");
});

describe("bindHarnessSessionTurn", () => {
  const args = {
    owner: EVAL_OWNER,
    leaseId: "lease-1",
    turnId: "turn-1",
    servers: [{ serverId: "srv-a", policyDigest: "digest-1" }],
    bearer: "tok",
  };

  it("fails closed when Eval binding omits its frozen evidence decision", async () => {
    mockFetch(() => Response.json({
      ok: true,
      bound: true,
      handles: { "srv-a": "handle-1" },
    }));
    await expect(bindHarnessSessionTurn(args)).resolves.toMatchObject({
      ok: false,
      status: 502,
      error: "The session binding returned no frozen Eval evidence decision.",
    });
  });

  it("returns the backend-frozen Eval evidence decision with the handle", async () => {
    mockFetch(() => Response.json({
      ok: true,
      bound: true,
      handles: { "srv-a": "handle-1" },
      harnessEvidence: { captureEnabled: false, gradingSource: "narration" },
    }));
    await expect(bindHarnessSessionTurn(args)).resolves.toEqual({
      ok: true,
      handles: { "srv-a": "handle-1" },
      harnessEvidence: { captureEnabled: false, gradingSource: "narration" },
    });
  });

  it("allows quick Eval session binding without suite evidence", async () => {
    mockFetch(() => Response.json({
      ok: true,
      bound: true,
      handles: { "srv-a": "handle-1" },
    }));
    await expect(
      bindHarnessSessionTurn({
        ...args,
        owner: { ...EVAL_OWNER, evalRunId: undefined },
      }),
    ).resolves.toEqual({ ok: true, handles: { "srv-a": "handle-1" } });
  });
});

describe("heartbeatHarnessSessionState — tri-state liveness", () => {
  const args = { owner: OWNER, leaseId: "l", leaseTtlMs: 300000, bearer: "t" };

  it("'ok' when the backend extends the lease", async () => {
    mockFetch(() => Response.json({ ok: true, extended: true }));
    expect(await heartbeatHarnessSessionState(args)).toBe("ok");
  });

  it("'lost' when the backend definitively reports the lease gone (extended:false)", async () => {
    mockFetch(() => Response.json({ ok: true, extended: false }));
    expect(await heartbeatHarnessSessionState(args)).toBe("lost");
  });

  it("'lost' on a definitive 4xx", async () => {
    mockFetch(
      () =>
        new Response(JSON.stringify({ ok: false, error: "nope" }), {
          status: 403,
        }),
    );
    expect(await heartbeatHarnessSessionState(args)).toBe("lost");
  });

  it("'retryable' on a transient 5xx (don't abort on a blip)", async () => {
    mockFetch(
      () =>
        new Response(JSON.stringify({ ok: false, error: "boom" }), {
          status: 500,
        }),
    );
    expect(await heartbeatHarnessSessionState(args)).toBe("retryable");
  });

  it("'retryable' on a network failure", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error("ECONNRESET");
    }) as unknown as typeof fetch;
    expect(await heartbeatHarnessSessionState(args)).toBe("retryable");
  });
});

describe("getHarnessResumeEligibility", () => {
  const warmState = (sandboxId: string): HarnessResumePayload => ({
    harnessSessionId: "h1",
    computerId: "comp",
    resumeState: {
      type: "resume-session",
      data: { bridge: { port: 9, token: "t", sandboxId } },
    },
  });

  it("no prior state → fresh, no reason (normal first turn)", () => {
    expect(
      getHarnessResumeEligibility({ state: null, computerId: "comp", sandboxId: "sb" }),
    ).toEqual({ resume: false });
  });

  it("computerId moved → sandbox-replaced (no resume)", () => {
    expect(
      getHarnessResumeEligibility({
        state: warmState("sb"),
        computerId: "OTHER",
        sandboxId: "sb",
      }),
    ).toEqual({ resume: false, reason: "sandbox-replaced" });
  });

  it("bridge sandboxId differs → sandbox-replaced (box swapped under same computer)", () => {
    expect(
      getHarnessResumeEligibility({
        state: warmState("OLD-SANDBOX"),
        computerId: "comp",
        sandboxId: "NEW-SANDBOX",
      }),
    ).toEqual({ resume: false, reason: "sandbox-replaced" });
  });

  it("matching computer + sandbox → resume, no reason", () => {
    expect(
      getHarnessResumeEligibility({
        state: warmState("sb"),
        computerId: "comp",
        sandboxId: "sb",
      }),
    ).toEqual({ resume: true });
  });

  it("legacy stop()-created sidecar (no bridge coords) → cold resume, flagged", () => {
    const legacy: HarnessResumePayload = {
      harnessSessionId: "h1",
      computerId: "comp",
      resumeState: { type: "resume-session", data: {} },
    };
    expect(
      getHarnessResumeEligibility({ state: legacy, computerId: "comp", sandboxId: "sb" }),
    ).toEqual({ resume: true, reason: "legacy-cold-resume" });
  });
});

describe("commitHarnessSessionState", () => {
  function commitForm() {
    return commitHarnessSessionState({
      owner: OWNER,
      leaseId: "lease",
      expectedStateVersion: 1,
      harnessSessionId: "h1",
      resumeState: {},
      computerId: "comp",
      runtimeFingerprint: "fp",
      bearer: "t",
      apiInputPause: {
        turnId: "turn", executionOwnerToken: "owner", continuationId: "continuation",
        operationId: "op", serverId: "server", hostId: "host", hostConfigId: "config",
        toolCallId: "call", toolName: "tool", toolInputDigest: "digest",
        resumeRequestJson: "{}", pendingInputRequests: [],
      },
    });
  }

  it("recovers a lost form commit request with the same lease and checkpoint", async () => {
    const fetchCommit = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("connection closed"))
      .mockResolvedValueOnce(Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetchCommit);
    await expect(commitForm()).resolves.toBe(true);
    expect(fetchCommit).toHaveBeenCalledTimes(2);
    const requests = fetchCommit.mock.calls.map(([url, init]) => [url, init?.body]);
    expect(requests[1]).toEqual(requests[0]);
  });

  it("keeps a form commit unconfirmed when the retry loses the version fence", async () => {
    const fetchCommit = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("connection closed"))
      .mockResolvedValueOnce(Response.json(
        { ok: false, error: "harness_commit_version_conflict" },
        { status: 409 },
      ));
    vi.stubGlobal("fetch", fetchCommit);
    await expect(commitForm()).rejects.toBeInstanceOf(ApiFormCommitUnconfirmedError);
    expect(fetchCommit).toHaveBeenCalledTimes(2);
  });

  it("keeps the form unconfirmed without retrying a rejected lease", async () => {
    const fetchCommit = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(
      { ok: false, error: "harness_commit_lease_mismatch" },
      { status: 409 },
    ));
    vi.stubGlobal("fetch", fetchCommit);
    await expect(commitForm()).rejects.toBeInstanceOf(ApiFormCommitUnconfirmedError);
    expect(fetchCommit).toHaveBeenCalledTimes(1);
  });

  it("returns false (non-fatal) when the commit endpoint rejects", async () => {
    mockFetch(
      () =>
        new Response(
          JSON.stringify({
            ok: false,
            error: "harness_commit_version_conflict",
          }),
          { status: 409 },
        ),
    );
    const ok = await commitHarnessSessionState({
      owner: OWNER,
      leaseId: "l",
      expectedStateVersion: 0,
      harnessSessionId: "h1",
      resumeState: {},
      computerId: "comp",
      runtimeFingerprint: "fp",
      bearer: "t",
    });
    expect(ok).toBe(false);
  });
});

describe("commitEvalHarnessTurnCheckpoint transport deadlines", () => {
  const checkpoint = {
    ...EVAL_OWNER,
    leaseId: "lease-1",
    expectedStateVersion: 1,
    harnessSessionId: "session-1",
    resumeState: { type: "resume-session", data: {} },
    computerId: "sandbox-row-1",
    runtimeFingerprint: "fp",
  };

  it("preserves the turn deadline when the real session-state fetch aborts", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const signal = init?.signal;
      if (!signal) throw new Error("Expected the session-state request signal");
      if (signal.aborted) throw signal.reason;
      await new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      throw new Error("unreachable");
    }));

    const error = await commitEvalHarnessTurnCheckpoint(
      checkpoint,
      "Bearer eval-token",
      EVAL_OWNER,
      undefined,
      25,
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(EvalHarnessCheckpointCommitError);
    expect(deadlineClockOf(error)).toBe("turn");
    expect(globalThis.fetch).toHaveBeenCalledOnce();
  });

  it("keeps independent user cancellation distinct from a turn deadline", async () => {
    let requestStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      requestStarted = resolve;
    });
    vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const signal = init?.signal;
      if (!signal) throw new Error("Expected the session-state request signal");
      requestStarted();
      if (signal.aborted) throw signal.reason;
      await new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      throw new Error("unreachable");
    }));
    const controller = new AbortController();
    const cancellationReason = new DOMException("User cancelled", "AbortError");
    const pending = commitEvalHarnessTurnCheckpoint(
      checkpoint,
      "Bearer eval-token",
      EVAL_OWNER,
      controller.signal,
      30_000,
    ).catch((cause: unknown) => cause);
    await started;
    controller.abort(cancellationReason);
    const error = await pending;

    expect(error).toBeInstanceOf(EvalHarnessCheckpointCommitError);
    expect(deadlineClockOf(error)).toBeUndefined();
    if (!(error instanceof EvalHarnessCheckpointCommitError)) throw new Error("Expected checkpoint commit error");
    expect(error.cause).toBe(cancellationReason);
  });

  it("rejects an oversized checkpoint before sending it", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const largeCheckpoint = {
      ...checkpoint,
      resumeState: {
        type: "resume-session",
        data: { transcript: "x".repeat(800 * 1024) },
      },
    };

    const error = await commitEvalHarnessTurnCheckpoint(
      largeCheckpoint,
      "Bearer eval-token",
      EVAL_OWNER,
      undefined,
      30_000,
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(EvalHarnessCheckpointCommitError);
    expect(deadlineClockOf(error)).toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps the independent 30-second save cap distinct from the turn deadline", async () => {
    vi.useFakeTimers();
    try {
      let requestStarted!: () => void;
      let requestSignal: AbortSignal | undefined;
      const started = new Promise<void>((resolve) => {
        requestStarted = resolve;
      });
      vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        const signal = init?.signal;
        if (!signal) throw new Error("Expected the session-state request signal");
        requestSignal = signal;
        requestStarted();
        if (signal.aborted) throw signal.reason;
        await new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
        throw new Error("unreachable");
      }));

      const pending = commitEvalHarnessTurnCheckpoint(
        checkpoint,
        "Bearer eval-token",
        EVAL_OWNER,
        undefined,
        45_000,
      ).catch((cause: unknown) => cause);
      await started;
      await vi.advanceTimersByTimeAsync(30_000);
      const error = await pending;

      expect(error).toBeInstanceOf(EvalHarnessCheckpointCommitError);
      expect(deadlineClockOf(error)).toBeUndefined();
      expect(globalThis.fetch).toHaveBeenCalledOnce();
      if (!(error instanceof EvalHarnessCheckpointCommitError)) throw new Error("Expected checkpoint commit error");
      expect(error.cause).toBe(requestSignal?.reason);
    } finally {
      vi.useRealTimers();
    }
  });

  it("aborts a hung authorization at the independent save cap", async () => {
    vi.useFakeTimers();
    const abortSpy = vi.spyOn(AbortController.prototype, "abort");
    try {
      let authorizationStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        authorizationStarted = resolve;
      });
      const pending = commitEvalHarnessTurnCheckpoint(
        checkpoint,
        () => {
          authorizationStarted();
          return new Promise<string>(() => {});
        },
        EVAL_OWNER,
        undefined,
        45_000,
      ).catch((cause: unknown) => cause);
      await started;
      await vi.advanceTimersByTimeAsync(30_000);
      const error = await pending;
      const saveCapReason = abortSpy.mock.calls
        .map(([reason]) => reason)
        .find((reason) => reason instanceof DOMException && reason.message === "Eval checkpoint save cap expired");

      expect(error).toBeInstanceOf(EvalHarnessCheckpointCommitError);
      expect(deadlineClockOf(error)).toBeUndefined();
      expect(saveCapReason).toBeDefined();
      if (!(error instanceof EvalHarnessCheckpointCommitError)) throw new Error("Expected checkpoint commit error");
      expect(error.cause).toBe(saveCapReason);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a storage refusal distinct from a turn deadline", async () => {
    mockFetch(async () => Response.json({ ok: false, error: "storage refused" }, { status: 503 }));

    const error = await commitEvalHarnessTurnCheckpoint(
      checkpoint,
      "Bearer eval-token",
      EVAL_OWNER,
      undefined,
      30_000,
    ).catch((cause: unknown) => cause);

    expect(error).toBeInstanceOf(EvalHarnessCheckpointCommitError);
    expect(deadlineClockOf(error)).toBeUndefined();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimHarnessSessionState,
  commitHarnessSessionState,
  getHarnessResumeEligibility,
  heartbeatHarnessSessionState,
  bindHarnessSessionTurn,
  sessionClaimConflictMessage,
  type HarnessOwnerRef,
  type HarnessResumePayload,
} from "../harness-session-state";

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

  it("sends duplicate approval claims through the mocked backend fence", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    let claimCount = 0;
    mockFetch((_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      claimCount += 1;
      return claimCount === 1
        ? Response.json({ ok: true, state: null, stateVersion: 2 })
        : new Response(JSON.stringify({ ok: false, error: "harness_approval_pending" }), {
            status: 409,
          });
    });
    const claim = (leaseId: string) =>
      claimHarnessSessionState({
        owner: OWNER,
        approvalCalls: [{ approvalId: "test-approval", toolCallId: "test-call" }],
        runtimeFingerprint: "fp",
        leaseId,
        leasedBy: "test-instance",
        leaseTtlMs: 300000,
        bearer: "tok",
      });

    const results = await Promise.all([claim("lease-a"), claim("lease-b")]);
    expect(results.map((result) => result.ok)).toEqual([true, false]);
    expect(bodies).toHaveLength(2);
    expect(bodies.map((body) => body.approvalCalls)).toEqual([
      [{ approvalId: "test-approval", toolCallId: "test-call" }],
      [{ approvalId: "test-approval", toolCallId: "test-call" }],
    ]);
  });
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

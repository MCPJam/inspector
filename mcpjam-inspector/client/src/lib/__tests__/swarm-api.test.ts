import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authFetchMock = vi.fn();
vi.mock("@/lib/session-token", () => ({
  authFetch: (...args: unknown[]) => authFetchMock(...args),
}));

import {
  groupSwarmSessionsByGoal,
  groupSwarmSessionsByRun,
  journeySessionRowToThread,
  fetchSwarmFundingPreview,
  fundingChangeOf,
  launchJourneyRun,
  LaunchJourneyRunError,
  launchSwarmRun,
  LaunchSwarmRunError,
  resumeSwarmRun,
  generateSwarmPersonaBatch,
  SwarmGenerateError,
} from "@/lib/swarm-api";
import type {
  PersonaTrackRecord,
  JourneyRollup,
  JourneySessionRow,
} from "@/lib/swarm-api";
import { signInRemedyMessage } from "@/lib/sign-in-required";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

beforeEach(() => {
  authFetchMock.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("launchJourneyRun", () => {
  it("keeps the AI key policy's launch problems from a top-level body", async () => {
    const problems = [
      {
        dependency: "judge",
        label: "The judge",
        code: "org_keys_required",
        reason: "The judge is not a model from an organization provider.",
      },
    ];
    authFetchMock.mockResolvedValue(
      jsonResponse(403, {
        code: "org_keys_required",
        message: "This organization requires its own provider keys…",
        problems,
      }),
    );

    const error = await launchJourneyRun({
      journeyId: "journey-1",
      projectId: "proj-1",
      launchKey: "lk-org",
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(LaunchJourneyRunError);
    expect((error as LaunchJourneyRunError).code).toBe("org_keys_required");
    expect((error as LaunchJourneyRunError).details).toEqual({ problems });
  });

  it("POSTs to the swarm REST route with projectId + launchKey and returns the runId on 202", async () => {
    authFetchMock.mockResolvedValue(jsonResponse(202, { runId: "run-1" }));

    const result = await launchJourneyRun({
      journeyId: "journey-1",
      projectId: "proj-1",
      launchKey: "lk-abc",
    });

    expect(result).toEqual({ runId: "run-1" });
    expect(authFetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = authFetchMock.mock.calls[0]!;
    expect(url).toBe("/api/web/swarm/journeys/journey-1/runs");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({
      projectId: "proj-1",
      launchKey: "lk-abc",
    });
  });

  it("url-encodes the journeyId path segment", async () => {
    authFetchMock.mockResolvedValue(jsonResponse(202, { runId: "run-2" }));
    await launchJourneyRun({
      journeyId: "a/b?c",
      projectId: "proj-1",
      launchKey: "lk",
    });
    expect(authFetchMock.mock.calls[0]![0]).toBe(
      "/api/web/swarm/journeys/a%2Fb%3Fc/runs"
    );
  });

  it("throws a LaunchJourneyRunError carrying the 4xx status + backend message", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(400, { code: "VALIDATION_ERROR", message: "This journey has no pinned hosts to run" })
    );

    await expect(
      launchJourneyRun({
        journeyId: "journey-1",
        projectId: "proj-1",
        launchKey: "lk",
      })
    ).rejects.toMatchObject({
      name: "LaunchJourneyRunError",
      status: 400,
      message: "This journey has no pinned hosts to run",
    });
  });

  it("falls back to a generic message when the error body has none", async () => {
    authFetchMock.mockResolvedValue(jsonResponse(500, {}));
    let err: unknown;
    try {
      await launchJourneyRun({
        journeyId: "j",
        projectId: "p",
        launchKey: "lk",
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(LaunchJourneyRunError);
    expect((err as LaunchJourneyRunError).status).toBe(500);
    expect((err as LaunchJourneyRunError).message).toMatch(/500/);
  });

  it("throws when a 2xx returns no runId", async () => {
    authFetchMock.mockResolvedValue(jsonResponse(202, {}));
    await expect(
      launchJourneyRun({ journeyId: "j", projectId: "p", launchKey: "lk" })
    ).rejects.toBeInstanceOf(LaunchJourneyRunError);
  });
});

/**
 * CONTRACT: the client DTOs must match the backend `personas:getPersonaTrackRecord`
 * / `journeys:getJourneyRollup` / `listSessionsBy*` shapes EXACTLY. The object
 * literals below are checked structurally by TS (excess-property check fails on
 * a wrong/extra key), and `Object.keys` asserts the shape at runtime. These are
 * the fixtures a real backend row would deserialize into — if the backend key
 * set drifts, this fails instead of silently rendering blank counts.
 */
describe("swarm rollup DTO contracts", () => {
  it("PersonaTrackRecord = { personaRefId, runCount, sessionCount, readiness, sessionExamples }", () => {
    const record: PersonaTrackRecord = {
      personaRefId: "persona-1",
      runCount: 3,
      sessionCount: 12,
      readiness: { ready: 8, needsAttention: 3, notReady: 1 },
      sessionExamples: [{ chatSessionId: "synth_1" }],
    };
    expect(Object.keys(record).sort()).toEqual(
      [
        "personaRefId",
        "readiness",
        "runCount",
        "sessionCount",
        "sessionExamples",
      ].sort()
    );
    // The old (wrong) keys must be gone.
    expect(record).not.toHaveProperty("totalRuns");
    expect(record).not.toHaveProperty("totalSessions");
    expect(record).not.toHaveProperty("hostBreakdown");
  });

  it("JourneyRollup = { journeyRefId, runCount, hosts[] } with the per-host outcome rollup", () => {
    const rollup: JourneyRollup = {
      journeyRefId: "journey-1",
      runCount: 2,
      hosts: [
        {
          hostId: "host-1",
          total: 4,
          succeeded: 3,
          failed: 1,
          rateLimited: 0,
          readiness: { ready: 3 },
        },
      ],
    };
    expect(Object.keys(rollup).sort()).toEqual(
      ["hosts", "journeyRefId", "runCount"].sort()
    );
    expect(Object.keys(rollup.hosts[0]!).sort()).toEqual(
      ["failed", "hostId", "rateLimited", "readiness", "succeeded", "total"].sort()
    );
    // Not the old flat `hostSummaries` / `totalRuns`.
    expect(rollup).not.toHaveProperty("hostSummaries");
    expect(rollup).not.toHaveProperty("totalRuns");
  });

  it("JourneySessionRow (JourneySessionDto) is keyed by `id` and carries Sessions-tab list fields", () => {
    const row: JourneySessionRow = {
      id: "thread-1",
      chatSessionId: "synth_run_host_0",
      projectId: "proj-1",
      hostId: "host-1",
      personaRefId: "persona-1",
      journeyRunId: "run-1",
      journeyRefId: "journey-1",
      status: "completed",
      modelId: "anthropic/claude-haiku-4.5",
      startedAt: 1,
      lastActivityAt: 2,
      messageCount: 4,
      firstMessagePreview: "hello",
      personaLabel: "Persona One",
      visitorDisplayName: "Persona One",
      synthetic: true,
      readiness: { status: "completed", verdict: "ready", issueCount: 0 },
    };
    // The identifier the viewer + deep-link consume is `id`.
    expect(row.id).toBe("thread-1");
    expect(row).not.toHaveProperty("_id");
    expect(row).not.toHaveProperty("personaId");
    expect(row.messageCount).toBe(4);
    expect(row.personaLabel).toBe("Persona One");
    expect(row.journeyRunId).toBe("run-1");
  });

  it("journeySessionRowToThread maps list rows into ShareUsageThreadList shape", () => {
    const thread = journeySessionRowToThread(
      {
        id: "thread-1",
        chatSessionId: "synth_1",
        projectId: "proj-1",
        hostId: "host-1",
        personaRefId: "persona-1",
        startedAt: 10,
        messageCount: 3,
        firstMessagePreview: "hi",
      },
      "Fallback Name",
    );
    expect(thread).toMatchObject({
      _id: "thread-1",
      sourceType: "swarm",
      visitorDisplayName: "Fallback Name",
      synthetic: true,
      messageCount: 3,
      personaLabel: "Fallback Name",
    });
    expect(thread).not.toHaveProperty("serverAvailability");
  });

  it("journeySessionRowToThread keeps serverAvailability entries when present", () => {
    const serverAvailability = [
      {
        serverId: "srv_orders",
        serverName: "orders-server",
        totalCalls: 4,
        answeredCalls: 1,
        unansweredCalls: 3,
        endedUnanswered: true,
        answeringAtEnd: false,
        status: "down_until_end" as const,
        primaryErrorType: "ECONNREFUSED",
        primaryErrorReason: "unreachable",
      },
    ];
    const thread = journeySessionRowToThread({
      id: "thread-2",
      chatSessionId: "synth_2",
      projectId: "proj-1",
      hostId: "host-1",
      startedAt: 10,
      messageCount: 2,
      serverAvailability,
    });
    expect(thread.serverAvailability).toEqual(serverAvailability);
  });

  it("journeySessionRowToThread resolves whether the session never ran (#5188)", () => {
    const row = (
      lifecycle: string | null,
      messageCount: number,
    ): JourneySessionRow => ({
      id: "thread-1",
      chatSessionId: "synth_1",
      projectId: "proj-1",
      hostId: "host-1",
      startedAt: 10,
      messageCount,
      ...(lifecycle
        ? { verdict: { lifecycle } as unknown as JourneySessionRow["verdict"] }
        : {}),
    });
    // Refused before it said anything.
    expect(journeySessionRowToThread(row("broke", 0)).neverRan).toBe(true);
    expect(journeySessionRowToThread(row("limited", 0)).neverRan).toBe(true);
    // Ran, then failed: a finding about the server, not a refusal.
    expect(journeySessionRowToThread(row("broke", 5)).neverRan).toBe(false);
    expect(journeySessionRowToThread(row("ran", 5)).neverRan).toBe(false);
    // No verdict, no claim either way.
    expect(journeySessionRowToThread(row(null, 0))).not.toHaveProperty(
      "neverRan",
    );
    // No message count either: an absent count is unknown, not zero, so a
    // broke verdict alone does not make the session one that never ran.
    expect(
      journeySessionRowToThread({
        ...row("broke", 0),
        messageCount: undefined,
      }),
    ).not.toHaveProperty("neverRan");
  });

  it("groupSwarmSessionsByRun clusters rows by journeyRunId, newest run first", () => {
    const row = (
      id: string,
      runId: string | undefined,
      lastActivityAt: number,
    ): JourneySessionRow =>
      ({
        id,
        chatSessionId: `synth_${id}`,
        projectId: "proj-1",
        journeyRunId: runId,
        startedAt: lastActivityAt - 100,
        lastActivityAt,
        messageCount: 1,
      }) as JourneySessionRow;

    const groups = groupSwarmSessionsByRun([
      row("a", "run-old", 100),
      row("b", "run-new", 300),
      row("c", "run-new", 200),
      row("d", undefined, 50),
    ]);

    expect(groups.map((g) => g.runId)).toEqual(["run-new", "run-old", null]);
    expect(groups[0].rows.map((r) => r.id)).toEqual(["b", "c"]);
    expect(groups[2].rows.map((r) => r.id)).toEqual(["d"]);
  });

  it("groupSwarmSessionsByGoal clusters rows by journeyRefId, newest first", () => {
    const row = (
      id: string,
      journeyRefId: string | undefined,
      lastActivityAt: number,
    ): JourneySessionRow =>
      ({
        id,
        chatSessionId: `synth_${id}`,
        projectId: "proj-1",
        journeyRefId,
        startedAt: lastActivityAt - 100,
        lastActivityAt,
        messageCount: 1,
      }) as JourneySessionRow;

    const groups = groupSwarmSessionsByGoal([
      row("a", "goal-old", 100),
      row("b", "goal-new", 300),
      row("c", "goal-new", 200),
      row("d", undefined, 50),
    ]);

    expect(groups.map((g) => g.runId)).toEqual(["goal-new", "goal-old", null]);
    expect(groups[0].rows.map((r) => r.id)).toEqual(["b", "c"]);
    expect(groups[2].rows.map((r) => r.id)).toEqual(["d"]);
  });
});

/**
 * The MCPJam cap during persona GENERATION — the surface BB-151 was reported
 * from, which is the Describe step and not a running swarm.
 *
 * `SwarmGenerateError` keeps only status + message, so a limit recognized any
 * later than this reads as an unclassified failure and renders as the error
 * catalog's "Unknown error". Raising it here also covers every other
 * generation call, which share this one helper.
 */
describe("generateSwarmPersonaBatch — MCPJam limit", () => {
  beforeEach(() => {
    useMCPJamLimitDialogStore.setState({
      isOpen: false,
      hasPendingLimit: false,
      outOfCreditsHit: false,
      outOfCreditsOrganizationId: null,
      intent: null,
      organizationId: null,
      pendingInput: null,
      surface: null,
      // Not incidental: `notifyLimitHit` only reaches `isOpen` once an auth
      // status is known. Left at the store's default `"loading"` these tests
      // would pass on the pending branch without the dialog ever opening.
      authStatus: "signedIn",
    });
  });

  const generate = () =>
    generateSwarmPersonaBatch({
      projectId: "proj-1",
      environmentId: "env-1",
      personaCount: 3,
      journeyCount: 5,
    });

  it("raises the top-up dialog on the daily cap, and still throws", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(429, {
        ok: false,
        code: "user_rate_limit",
        limitKind: "total",
        message: "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.",
      })
    );

    let err: unknown;
    try {
      await generate();
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SwarmGenerateError);
    // The create flow reads this to stay out of the dialog's way: the modal
    // carries the same sentence plus the actions, so a card under the form
    // would repeat it with nothing to act on.
    expect((err as SwarmGenerateError).limitDialogRaised).toBe(true);
    // The dialog is OPEN, not merely flagged — the whole point is that the
    // user gets a way out without leaving the create flow.
    const state = useMCPJamLimitDialogStore.getState();
    expect(state.isOpen).toBe(true);
    expect(state.intent).toBe("topup");
    // Drives which actions the dialog offers: no swarm screen mounts the
    // model picker the BYOK link drives, so it must not be shown one.
    expect(state.surface).toBe("swarm");
    // Read off the message through the SDK catalog, the same classifier the
    // error card uses — so the modal can't tell a Free org its allowance
    // renews with the billing period.
    expect(state.period).toBe("daily");
  });

  it("carries the monthly period through for a Team org", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(429, {
        ok: false,
        code: "user_rate_limit",
        limitKind: "total",
        message:
          "Monthly MCPJam model limit reached. Buy credits or wait for the next billing period.",
      })
    );

    await expect(generate()).rejects.toBeInstanceOf(SwarmGenerateError);
    // Telling this org to wait for tomorrow would be plain wrong — a monthly
    // allowance can be weeks from renewing.
    expect(useMCPJamLimitDialogStore.getState().period).toBe("monthly");
  });

  it("leaves an ordinary generation failure alone", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(500, { message: "Generation backend is unavailable." })
    );

    let err: unknown;
    try {
      await generate();
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SwarmGenerateError);
    // Nothing took this one over, so the create flow still cards it.
    expect((err as SwarmGenerateError).limitDialogRaised).toBe(false);
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });
});

/**
 * Launching a goal run spends model budget exactly like generation does, so it
 * gets the same wall. Before this it threw a bare message that each caller
 * printed raw.
 */
describe("launchJourneyRun — MCPJam limit", () => {
  beforeEach(() => {
    useMCPJamLimitDialogStore.setState({
      isOpen: false,
      hasPendingLimit: false,
      outOfCreditsHit: false,
      outOfCreditsOrganizationId: null,
      intent: null,
      organizationId: null,
      pendingInput: null,
      surface: null,
      // Without a known auth status `notifyLimitHit` stops on the pending
      // branch and the dialog never opens — the assertions below would pass
      // vacuously.
      authStatus: "signedIn",
    });
  });

  it("raises the top-up dialog on the daily cap, and still throws", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(429, {
        ok: false,
        code: "user_rate_limit",
        limitKind: "total",
        message:
          "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.",
      })
    );

    let err: unknown;
    try {
      await launchJourneyRun({ projectId: "proj-1", journeyId: "goal-1" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(LaunchJourneyRunError);
    // Every launch caller reads this to stay out of the dialog's way.
    expect((err as LaunchJourneyRunError).limitDialogRaised).toBe(true);
    const state = useMCPJamLimitDialogStore.getState();
    expect(state.isOpen).toBe(true);
    expect(state.intent).toBe("topup");
    // No swarm screen mounts the model picker the BYOK link drives.
    expect(state.surface).toBe("swarm");
  });

  it("opens the dialog again when the same goal is launched again", async () => {
    // A launch failure is the user's own action, so it is never deduped: the
    // dialog is the only answer the button gives.
    authFetchMock.mockResolvedValue(
      jsonResponse(429, {
        ok: false,
        code: "user_rate_limit",
        limitKind: "total",
        message:
          "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.",
      }),
    );
    const launch = async () => {
      try {
        await launchJourneyRun({
          projectId: "proj-1",
          journeyId: "goal-1",
          launchKey: "lk-relaunch",
        });
      } catch (e) {
        return e as LaunchJourneyRunError;
      }
      throw new Error("expected the launch to be refused");
    };

    const first = await launch();
    expect(first.limitDialogRaised).toBe(true);
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(true);
    useMCPJamLimitDialogStore.getState().close();

    const second = await launch();
    expect(second.limitDialogRaised).toBe(true);
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(true);
  });

  it("classifies a body that names the limit only under `error`", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(429, {
        ok: false,
        error: "user_rate_limit",
      })
    );

    await expect(
      launchJourneyRun({ projectId: "proj-1", journeyId: "goal-1" })
    ).rejects.toBeInstanceOf(LaunchJourneyRunError);
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(true);
  });

  it("leaves an ordinary launch rejection to the caller", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(409, { ok: false, message: "This goal is already running." })
    );

    let err: unknown;
    try {
      await launchJourneyRun({ projectId: "proj-1", journeyId: "goal-1" });
    } catch (e) {
      err = e;
    }
    expect((err as LaunchJourneyRunError).limitDialogRaised).toBe(false);
    expect((err as LaunchJourneyRunError).message).toBe(
      "This goal is already running."
    );
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });
});

/**
 * A guest generating personas.
 *
 * The backend refuses at the door with 403 `sign_in_required`, before it reads
 * the body and before it reserves the platform lane. The proxy forwards that
 * whole refusal envelope as `details`, so its `code` is the backend's own —
 * the response's top-level `code` is the
 * proxy's HTTP-shaped one, `FORBIDDEN` for every 403 whatever caused it, and
 * "not a member of this project" is also a 403 that signing in does not fix.
 */
describe("generateSwarmPersonaBatch — sign-in refusal", () => {
  const generate = () =>
    generateSwarmPersonaBatch({
      projectId: "proj-1",
      environmentId: "env-1",
      personaCount: 3,
      journeyCount: 5,
    });

  async function refusalFrom(body: unknown): Promise<SwarmGenerateError> {
    authFetchMock.mockResolvedValue(jsonResponse(403, body));
    let err: unknown;
    try {
      await generate();
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SwarmGenerateError);
    return err as SwarmGenerateError;
  }

  it("flags the refusal so the surface can offer sign-in", async () => {
    const err = await refusalFrom({
      code: "FORBIDDEN",
      message: "Sign in to generate personas and journeys.",
      details: { ok: false, code: "sign_in_required", feature: "swarm generation" },
    });
    // Asserted through the consumer's question rather than a field on the
    // class: `signInRemedyMessage` is the one owner of "is this a sign-in
    // refusal", so a class that stopped carrying the envelope would fail here
    // even while every field it does carry still looked right.
    expect(signInRemedyMessage(err)).toBe(
      "Sign in to generate personas and journeys.",
    );
    expect(err.status).toBe(403);
  });

  it("survives the `normalized` block the real proxy always attaches", async () => {
    // The fixture above omits `normalized`, and that omission hid a bug.
    // `handleRoute` runs every route error through `mapRuntimeError`, which
    // backfills `normalized`, and `webErrorFromRoute` serializes it — so on the
    // response a guest actually receives, `normalized` is ALWAYS there. With
    // the sign-in check below that branch, this threw `WebApiError` instead.
    //
    // Every field below is load-bearing: `isNormalizedError` is a full
    // structural check (slug, oneLine, docsAnchor, severity, rawMessage and
    // both arrays), and a fixture missing any one of them leaves `normalized`
    // undefined — which is a test that passes whichever order the branches are
    // in, and so pins nothing. The assertion that sees the ordering is the
    // CLASS one inside `refusalFrom`: both classes now carry the envelope, so
    // `signInRemedyMessage` answers the same either way.
    const err = await refusalFrom({
      code: "UNAUTHORIZED",
      message: "Sign in to generate personas and journeys.",
      details: { ok: false, code: "SIGN_IN_REQUIRED" },
      normalized: {
        slug: "unauthorized",
        title: "Sign in to generate personas and journeys.",
        oneLine: "Sign in to generate personas and journeys.",
        docsAnchor: "#unauthorized",
        severity: "error",
        rawMessage: "Sign in to generate personas and journeys.",
        likelyCauses: [],
        nextSteps: [],
      },
    });
    expect(signInRemedyMessage(err)).toBe(
      "Sign in to generate personas and journeys.",
    );
  });

  it("does NOT flag a 403 that signing in cannot fix", async () => {
    const err = await refusalFrom({
      code: "FORBIDDEN",
      message: "You are not a member of this project.",
    });
    expect(signInRemedyMessage(err)).toBeNull();
  });
});

describe("launchJourneyRun — sponsored conversations", () => {
  it("returns the funding the backend reports, and ignores a malformed one", async () => {
    authFetchMock.mockResolvedValueOnce(
      jsonResponse(202, {
        runId: "run-1",
        funding: { sponsored: 2, credits: 1, total: 3 },
      }),
    );
    authFetchMock.mockResolvedValueOnce(
      jsonResponse(202, { runId: "run-2", funding: { sponsored: "2" } }),
    );

    const first = await launchJourneyRun({
      journeyId: "j",
      projectId: "p",
      launchKey: "lk",
    });
    const second = await launchJourneyRun({
      journeyId: "j",
      projectId: "p",
      launchKey: "lk",
    });

    expect(first.funding).toEqual({ sponsored: 2, credits: 1, total: 3 });
    expect(second).toEqual({ runId: "run-2" });
  });

  it("surfaces a 409 swarm_funding_changed as a typed error that never opens the limit dialog", async () => {
    useMCPJamLimitDialogStore.setState(
      useMCPJamLimitDialogStore.getInitialState(),
    );
    authFetchMock.mockResolvedValue(
      jsonResponse(409, {
        code: "CONFLICT",
        message: "Sponsored conversations changed",
        details: {
          code: "swarm_funding_changed",
          expectedSponsored: 5,
          actualSponsored: 3,
          totalConversations: 15,
        },
      }),
    );

    const error = await launchJourneyRun({
      journeyId: "j",
      projectId: "p",
      launchKey: "lk",
    }).catch((e) => e);

    expect(error).toBeInstanceOf(LaunchJourneyRunError);
    expect(error.status).toBe(409);
    expect(error.limitDialogRaised).toBe(false);
    expect(fundingChangeOf(error)).toEqual({
      expectedSponsored: 5,
      actualSponsored: 3,
      totalConversations: 15,
    });
    expect(useMCPJamLimitDialogStore.getState().isOpen).toBe(false);
  });

  it("fundingChangeOf is undefined for every other error", () => {
    expect(fundingChangeOf(new Error("x"))).toBeUndefined();
    expect(
      fundingChangeOf(new LaunchJourneyRunError(409, "conflict", false, "other")),
    ).toBeUndefined();
    expect(
      fundingChangeOf(
        new LaunchJourneyRunError(402, "credits", false, "swarm_funding_changed"),
      ),
    ).toBeUndefined();
  });
});

describe("fetchSwarmFundingPreview", () => {
  it("POSTs the plan and normalizes the answer", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(200, {
        supported: true,
        remaining: 12.9,
        granted: 500,
        runs: [
          {
            sponsored: 5,
            credits: 10,
            total: 15,
            targets: [
              { targetId: "t1", eligible: false, reason: "harness" },
              { eligible: true },
            ],
          },
        ],
      }),
    );

    const preview = await fetchSwarmFundingPreview("proj-1", [
      { journeyRefId: "j1", sessionsPerTarget: 3 },
    ]);

    const [url, init] = authFetchMock.mock.calls[0]!;
    expect(url).toBe("/api/web/swarm/funding-preview");
    expect(JSON.parse(init.body)).toEqual({
      projectId: "proj-1",
      runs: [{ journeyRefId: "j1", sessionsPerTarget: 3 }],
    });
    expect(preview).toEqual({
      supported: true,
      remaining: 12,
      granted: 500,
      runs: [
        {
          sponsored: 5,
          credits: 10,
          total: 15,
          targets: [{ targetId: "t1", eligible: false, reason: "harness" }],
        },
      ],
    });
  });

  it("reads anything short of an explicit supported:true as unsupported", async () => {
    authFetchMock.mockResolvedValue(jsonResponse(200, {}));
    expect(await fetchSwarmFundingPreview("p", [])).toEqual({
      supported: false,
      remaining: 0,
      granted: 0,
      runs: [],
    });
  });

  it("throws on a failed request so callers can launch as before", async () => {
    authFetchMock.mockResolvedValue(jsonResponse(500, {}));
    await expect(fetchSwarmFundingPreview("p", [])).rejects.toThrow(/500/);
  });
});

describe("launchSwarmRun", () => {
  const launch = {
    swarmRunId: "sr_next",
    swarmId: null,
    sourceSwarmRunId: "sr_wave",
    state: "launching",
    createdAt: 1,
    goals: [{ goalId: "g1", launchKey: "k1", status: "started", runId: "r1" }],
  };

  it("POSTs the launch to the swarm-runs route and returns the launch it started", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(202, { swarmRunId: "sr_next", launch }),
    );

    const reply = await launchSwarmRun({
      projectId: "proj-1",
      swarmRun: "sr_wave",
      idempotencyKey: "key-1",
    });

    expect(reply).toEqual({ swarmRunId: "sr_next", launch });
    const [url, init] = authFetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/web/swarm/swarm-runs");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      projectId: "proj-1",
      swarmRun: "sr_wave",
      idempotencyKey: "key-1",
    });
  });

  it("throws a refusal with its backend code and the launch record it carries", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(409, {
        code: "CONFLICT",
        message:
          "Sponsored conversations changed while you were reviewing this launch.",
        details: {
          code: "swarm_funding_changed",
          expectedSponsored: 2,
          actualSponsored: 1,
          totalConversations: 4,
        },
        launch: { ...launch, state: "stopped" },
      }),
    );

    const error = await launchSwarmRun({
      projectId: "proj-1",
      swarmRun: "sr_wave",
      idempotencyKey: "key-1",
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(LaunchSwarmRunError);
    // A launch refusal like any other, so the funding reader takes it too.
    expect(error).toBeInstanceOf(LaunchJourneyRunError);
    expect(fundingChangeOf(error)).toEqual({
      expectedSponsored: 2,
      actualSponsored: 1,
      totalConversations: 4,
    });
    expect((error as LaunchSwarmRunError).launch?.state).toBe("stopped");
  });

  it("refuses a 2xx that names no swarm run", async () => {
    authFetchMock.mockResolvedValue(jsonResponse(202, { launch }));
    await expect(
      launchSwarmRun({ projectId: "p", swarmRun: "s", idempotencyKey: "k" }),
    ).rejects.toThrow(
      "The swarm run launched, but MCPJam couldn't open it. Find it in this swarm's runs.",
    );
  });
});

describe("resumeSwarmRun", () => {
  const launch = {
    swarmRunId: "sr_wave",
    swarmId: null,
    sourceSwarmRunId: null,
    state: "launching",
    createdAt: 1,
    goals: [{ goalId: "g1", launchKey: "k1", status: "pending" }],
  };

  it("POSTs the project to the swarm run's resume route and returns the launch", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(202, { swarmRunId: "sr_wave", launch }),
    );

    const reply = await resumeSwarmRun({
      projectId: "proj-1",
      swarmRunId: "sr_wave",
    });

    expect(reply).toEqual({ swarmRunId: "sr_wave", launch });
    const [url, init] = authFetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/web/swarm/swarm-runs/sr_wave/resume");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ projectId: "proj-1" });
  });

  it("encodes the swarm run id into the path", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(202, { swarmRunId: "sr/odd id", launch }),
    );
    await resumeSwarmRun({ projectId: "p", swarmRunId: "sr/odd id" });
    expect(authFetchMock.mock.calls[0]?.[0]).toBe(
      "/api/web/swarm/swarm-runs/sr%2Fodd%20id/resume",
    );
  });

  it.each([403, 409, 422, 429, 503])(
    "throws the refusal's own message for a %s, through the launch refusal parser",
    async (status) => {
      authFetchMock.mockResolvedValue(
        jsonResponse(status, { message: "A sentence to show." }),
      );
      const error = await resumeSwarmRun({
        projectId: "p",
        swarmRunId: "sr_wave",
      }).catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(LaunchSwarmRunError);
      expect((error as LaunchSwarmRunError).status).toBe(status);
      expect((error as LaunchSwarmRunError).message).toBe("A sentence to show.");
    },
  );

  it("falls back to a next step when the refusal has no message", async () => {
    authFetchMock.mockResolvedValue(jsonResponse(503, {}));
    await expect(
      resumeSwarmRun({ projectId: "p", swarmRunId: "sr_wave" }),
    ).rejects.toThrow("Couldn't resume the launch. Try again.");
  });

  it("raises the usage limit dialog for a limit, as Run again does", async () => {
    authFetchMock.mockResolvedValue(
      jsonResponse(429, {
        code: "user_rate_limit",
        message: "Daily MCPJam model limit reached. Use BYOK or try again tomorrow.",
      }),
    );
    const error = await resumeSwarmRun({
      projectId: "p",
      swarmRunId: "sr_wave",
    }).catch((caught: unknown) => caught);
    expect((error as LaunchSwarmRunError).limitDialogRaised).toBe(true);
    useMCPJamLimitDialogStore.getState().close();
  });

  it("refuses a 2xx that names no swarm run", async () => {
    authFetchMock.mockResolvedValue(jsonResponse(202, { launch }));
    await expect(
      resumeSwarmRun({ projectId: "p", swarmRunId: "sr_wave" }),
    ).rejects.toThrow(
      "The launch resumed, but MCPJam couldn't read where it got to. Reload the page to see it.",
    );
  });
});

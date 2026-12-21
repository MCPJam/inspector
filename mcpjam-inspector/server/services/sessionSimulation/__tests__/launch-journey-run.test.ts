import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `launchJourneyRun` — the launch, with the HTTP taken out of it.
 *
 * The extraction from `routes/web/swarm-runs.ts` exists so the v1 route can
 * reuse it rather than carry a second copy of a fan-out launcher. What these
 * pin is the ORDERING RULE that makes the function safe to call from either:
 *
 *   Once `createJourneyRun` returns, a DURABLE RUN ROW EXISTS. Anything that
 *   throws after that point orphans it — a run in the database with no runner,
 *   visible in the UI, advancing to nothing until the stale-run cron reaps it.
 *   So validation happens BEFORE the create, and the detached runner is started
 *   in a way that cannot throw back into the caller.
 *
 * And the DEDUPE rule, which is the difference between one billed run and two:
 * a replayed launch key must acknowledge the original and start NOTHING.
 */

const { createRunMock, startRunMock, rolloutMock, queryMock, localMock, ensureMock, finalizeMock } = vi.hoisted(() => ({
  createRunMock: vi.fn(),
  startRunMock: vi.fn(),
  rolloutMock: vi.fn(), queryMock: vi.fn(), localMock: vi.fn(), ensureMock: vi.fn(), finalizeMock: vi.fn(),
}));

vi.mock("../../swarm-agent.js", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, createJourneyRun: createRunMock, finalizePendingAttempts: finalizeMock };
});
vi.mock("../swarm-runner.js", () => ({ startJourneyRun: startRunMock }));
const authorizeMock = vi.hoisted(() => vi.fn());
vi.mock("../../../routes/web/auth.js", () => ({
  createAuthorizedManager: authorizeMock,
}));
vi.mock("../../evals/route-helpers.js", () => ({
  createConvexClient: () => ({ query: queryMock }),
}));
vi.mock("../../../utils/computers/hosted-browser-availability.js", () => ({
  isHostedBrowserAvailableFor: rolloutMock,
}));

// Per harness, as the real helper decides it: `localMock(harness)` stands in
// for "this harness is eligible for unattended local work here".
vi.mock("../../../utils/harness/local/run-resources.js", () => ({
  eligibleUnattendedLocalHarnesses: async (bearer: string, projectId: string, harnesses: Array<string | undefined> = []) => {
    const eligible: string[] = [];
    for (const harness of new Set(harnesses)) {
      if ((harness === "claude-code" || harness === "codex") && await localMock(harness, bearer, projectId)) eligible.push(harness);
    }
    return eligible;
  },
}));
vi.mock("../../../utils/harness/local/readiness.js", () => ({ ensureLocalHarnessTarget: ensureMock }));
vi.mock("../../../utils/harness/local/acting-user.js", () => ({ resolveLocalHarnessActor: async () => ({ userId: "user-1" }) }));
const { pageSwitchMock, sharedInterfaceMock } = vi.hoisted(() => ({
  pageSwitchMock: vi.fn(),
  sharedInterfaceMock: vi.fn(),
}));
vi.mock("../../../utils/shared-client-rollout.js", () => ({
  clientPageSwarmsEnabled: pageSwitchMock,
  sharedInterfaceEnabled: sharedInterfaceMock,
}));

import { launchJourneyRun } from "../launch-journey-run.js";
import { SwarmAgentError } from "../../swarm-agent.js";

const DEPS = {
  bearerToken: "create-jwt",
  getRunBearer: async () => "run-jwt",
  xaaIssuer: "https://issuer.test",
  callerContext: {} as never,
};

const INPUT = {
  projectId: "proj_1",
  journeyRefId: "jrn_1",
  launchKey: "key-1",
};

const created = (overrides: Record<string, unknown> = {}) => ({
  runId: "run_1",
  projectId: "proj_1",
  snapshot: {
    hosts: [{ hostId: "h1", targetId: "t1", serverIds: [], modelId: "m" }],
    sessionsPerTarget: 1,
    maxTurns: 4,
  },
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVEX_HTTP_URL", "https://convex.test");
  startRunMock.mockResolvedValue(undefined);
  rolloutMock.mockResolvedValue(false);
  pageSwitchMock.mockResolvedValue(false);
  sharedInterfaceMock.mockResolvedValue(false);
  localMock.mockResolvedValue(true);
  queryMock.mockImplementation(async (name: string) => {
    if (name === "journeys:getJourney") return { hostIds: ["h1"] };
    if (name === "projectEnvironments:getEnvironment") return { hostId: "h1" };
    if (name === "hosts:getHost") return { config: {} };
  });
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

/** The runner is started via setImmediate; let the microtask/timer queue drain. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("the client page switch", () => {
  it("is read once, before the run exists, and the run and its runner both get the answer", async () => {
    pageSwitchMock.mockResolvedValue(true);
    sharedInterfaceMock.mockResolvedValue(true);
    createRunMock.mockResolvedValue(created());

    await launchJourneyRun(DEPS, INPUT);
    await settle();

    expect(pageSwitchMock).toHaveBeenCalledTimes(1);
    expect(pageSwitchMock).toHaveBeenCalledWith("Bearer create-jwt");
    expect(sharedInterfaceMock).toHaveBeenCalledWith("Bearer create-jwt");
    expect(pageSwitchMock.mock.invocationCallOrder[0]).toBeLessThan(
      createRunMock.mock.invocationCallOrder[0]!,
    );
    // The run records the page, and its runner draws the page it recorded.
    expect(createRunMock.mock.calls[0]![2]).toMatchObject({ clientPage: true });
    expect(startRunMock.mock.calls[0]![0]).toMatchObject({ clientPage: true });
  });

  it.each([
    { pageSwitch: false, sharedInterface: true },
    { pageSwitch: true, sharedInterface: false },
  ])(
    "keeps today's page unless the shared interface it builds on is on too ($pageSwitch, $sharedInterface)",
    async ({ pageSwitch, sharedInterface }) => {
      pageSwitchMock.mockResolvedValue(pageSwitch);
      sharedInterfaceMock.mockResolvedValue(sharedInterface);
      createRunMock.mockResolvedValue(created());

      await launchJourneyRun(DEPS, INPUT);
      await settle();

      expect(createRunMock.mock.calls[0]![2]).toMatchObject({ clientPage: false });
      expect(startRunMock.mock.calls[0]![0]).toMatchObject({ clientPage: false });
      // Off, the shared interface is never asked: the run reads it per target, as before.
      if (!pageSwitch) expect(sharedInterfaceMock).not.toHaveBeenCalled();
    },
  );
});

describe("launchJourneyRun", () => {
  it("creates the run with the CREATE bearer and starts the runner", async () => {
    createRunMock.mockResolvedValue(created());

    const result = await launchJourneyRun(DEPS, INPUT);
    await settle();

    expect(result).toEqual({ runId: "run_1" });
    // The create runs inside the request, so it uses the request's bearer.
    expect(createRunMock.mock.calls[0]![1]).toBe("create-jwt");
    expect(startRunMock).toHaveBeenCalledTimes(1);
  });

  it("passes expectedSponsored to the create and returns the funding it reports", async () => {
    createRunMock.mockResolvedValue(
      created({ funding: { sponsored: 1, credits: 0, total: 1 } }),
    );

    const result = await launchJourneyRun(DEPS, {
      ...INPUT,
      expectedSponsored: 1,
    });
    await settle();

    expect(createRunMock.mock.calls[0]![2]).toMatchObject({
      expectedSponsored: 1,
    });
    expect(result).toEqual({
      runId: "run_1",
      funding: { sponsored: 1, credits: 0, total: 1 },
    });
  });

  it("omits expectedSponsored when the caller did not supply one", async () => {
    createRunMock.mockResolvedValue(created());

    await launchJourneyRun(DEPS, INPUT);
    await settle();

    expect(createRunMock.mock.calls[0]![2]).not.toHaveProperty(
      "expectedSponsored",
    );
  });

  it("hands the runner the per-conversation funding the backend allocated", async () => {
    const sessions = [{ targetId: "t1", sessionIdx: 0, funding: "starter" }];
    createRunMock.mockResolvedValue(created({ sessions }));

    await launchJourneyRun(DEPS, INPUT);
    await settle();

    expect(startRunMock.mock.calls[0]![0]).toMatchObject({
      sessionFunding: sessions,
    });
  });

  it("surfaces a funding mismatch as a typed 409 with its details, before any runner starts", async () => {
    createRunMock.mockRejectedValue(
      new SwarmAgentError(
        409,
        JSON.stringify({
          code: "swarm_funding_changed",
          message: "changed",
          details: {
            expectedSponsored: 5,
            actualSponsored: 3,
            totalConversations: 15,
          },
        }),
        "swarm-agent failed (409)",
      ),
    );

    const error = await launchJourneyRun(DEPS, {
      ...INPUT,
      expectedSponsored: 5,
    }).catch((e) => e);

    expect(error).toMatchObject({
      status: 409,
      code: "CONFLICT",
      details: {
        code: "swarm_funding_changed",
        expectedSponsored: 5,
        actualSponsored: 3,
        totalConversations: 15,
      },
    });
    await settle();
    expect(startRunMock).not.toHaveBeenCalled();
  });

  it("answers the AI key policy's launch refusal with every problem, before any runner starts", async () => {
    // The backend's create route wraps the ConvexError data under `error`.
    const problems = [
      {
        dependency: "persona",
        label: "The simulated user",
        code: "org_runtime_unsupported",
        reason:
          "The simulated user can't run on this organization's providers yet.",
      },
      {
        dependency: "judge",
        label: "The judge",
        code: "org_keys_required",
        reason:
          "The judge has no model chosen. Choose a judge model from an organization provider.",
      },
    ];
    createRunMock.mockRejectedValue(
      new SwarmAgentError(
        400,
        JSON.stringify({
          ok: false,
          code: "invalid_request",
          error: {
            code: "org_keys_required",
            message: `This organization requires its own provider keys for AI features, and this launch has 2 dependencies that can't run on them: ${problems
              .map((problem) => problem.reason)
              .join(" ")} ${"x".repeat(300)}`,
            problems,
          },
        }),
        "swarm-agent failed (400)",
      ),
    );

    const error = await launchJourneyRun(DEPS, INPUT).catch((e) => e);

    expect(error).toMatchObject({
      status: 403,
      message:
        "This organization requires its own provider keys for AI features, and this launch has dependencies that can't run on them.",
      details: {
        code: "org_keys_required",
        remediation: "choose_org_model",
        problems,
      },
    });
    await settle();
    expect(startRunMock).not.toHaveBeenCalled();
  });

  it("announces authorized server names before listing finishes", async () => {
    createRunMock.mockResolvedValue(created());
    await launchJourneyRun(DEPS, INPUT);
    await settle();
    const listing = Promise.withResolvers<void>();
    const onConnecting = vi.fn();
    authorizeMock.mockResolvedValueOnce({
      manager: { listTools: () => listing.promise },
      serverNamesById: { opaque: "stateless" },
    });
    const pending = startRunMock.mock.calls[0]![0].managerFactory(
      { hostId: "h1", targetId: "t1", serverIds: ["opaque"], modelId: "m" },
      { onConnecting },
    );
    await settle();
    expect(onConnecting).toHaveBeenCalledWith(["stateless"]);
    listing.resolve();
    await expect(pending).resolves.toMatchObject({
      connectedServerIds: ["opaque"],
    });
  });

  it("hands the runner a THUNK, not a captured token", async () => {
    // The run outlives the JWT that authorized it — a delegated token lives
    // about two hours and a wide fan-out runs longer. A captured string here
    // is the A-I2 bug rebuilt one layer up.
    createRunMock.mockResolvedValue(created());

    await launchJourneyRun(DEPS, INPUT);
    await settle();

    const opts = startRunMock.mock.calls[0]![0] as {
      getBearer: () => Promise<string>;
    };
    expect(typeof opts.getBearer).toBe("function");
    await expect(opts.getBearer()).resolves.toBe("run-jwt");
  });

  describe("hosted-browser rollout", () => {
    const browserHosts = created({
      snapshot: {
        hosts: [
          {
            hostId: "h1",
            targetId: "t1",
            serverIds: [],
            modelId: "m",
            builtInToolIds: ["bash", "browser"],
          },
          { hostId: "h2", targetId: "t2", serverIds: [], modelId: "m" },
        ],
        sessionsPerTarget: 1,
        maxTurns: 4,
      },
    });
    const startedToolIds = () =>
      (
        startRunMock.mock.calls[0]![0] as {
          hosts: Array<{ builtInToolIds?: string[] }>;
        }
      ).hosts.map((host) => host.builtInToolIds);

    it("drops `browser` when the backend says the member may not use it", async () => {
      // A member outside the rollout whose client still had `browser` saved
      // got a notice on every session about a tool they cannot see.
      createRunMock.mockResolvedValue(browserHosts);

      await launchJourneyRun(DEPS, INPUT);
      await settle();

      // Asked of the backend with the run's own bearer and project: the flag
      // is evaluated by email there, as the desktop reservation evaluates it.
      expect(rolloutMock).toHaveBeenCalledWith({
        bearer: "run-jwt",
        projectId: "proj_1",
        surface: "tools",
      });
      expect(startedToolIds()).toEqual([["bash"], undefined]);
    });

    it("keeps `browser` when the backend says the member may use it", async () => {
      rolloutMock.mockResolvedValue(true);
      createRunMock.mockResolvedValue(browserHosts);

      await launchJourneyRun(DEPS, INPUT);
      await settle();

      expect(startedToolIds()).toEqual([["bash", "browser"], undefined]);
    });

    it("drops `browser` when no run bearer can be had to ask", async () => {
      createRunMock.mockResolvedValue(browserHosts);

      await launchJourneyRun(
        {
          ...DEPS,
          getRunBearer: async () => {
            throw new Error("token exchange failed");
          },
        },
        INPUT,
      );
      await settle();

      expect(rolloutMock).not.toHaveBeenCalled();
      expect(startedToolIds()).toEqual([["bash"], undefined]);
    });

    it("skips the check when no host asks for a browser", async () => {
      createRunMock.mockResolvedValue(created());

      await launchJourneyRun(DEPS, INPUT);
      await settle();

      expect(rolloutMock).not.toHaveBeenCalled();
      expect(startRunMock).toHaveBeenCalledTimes(1);
    });
  });

  it("starts NOTHING when the launch key deduped onto an existing run", async () => {
    // The ORIGINAL launch's runner owns that run. A second runner would race
    // it — and its shutdown path (finalize-pending, abort finalizers, heartbeat
    // stop) can kill attempts the owner is still executing.
    createRunMock.mockResolvedValue(created({ deduped: true }));

    const result = await launchJourneyRun(DEPS, INPUT);
    await settle();

    expect(result).toEqual({ runId: "run_1", deduped: true });
    expect(startRunMock).not.toHaveBeenCalled();
  });

  it("binds the detached runner to the accepted run and never provisions a replay", async () => {
    const execution = vi.fn(async () => "single-run-token");
    const bindJourneyBearer = vi.fn(async () => execution);
    const deps = { ...DEPS, bindJourneyBearer };
    createRunMock.mockResolvedValueOnce(created()).mockResolvedValueOnce(created({ deduped: true }));
    await launchJourneyRun(deps, INPUT);
    await settle();
    expect(bindJourneyBearer).toHaveBeenCalledWith({ projectId: "proj_1", runId: "run_1" });
    expect(createRunMock.mock.calls[0]![1]).toBe("create-jwt");
    expect(await startRunMock.mock.calls[0]![0].getBearer()).toBe("single-run-token");
    await launchJourneyRun(deps, INPUT);
    expect(bindJourneyBearer).toHaveBeenCalledTimes(1);
    expect(startRunMock).toHaveBeenCalledTimes(1);
  });

  it("creates a scoped cloud run without reading general journey or host configuration", async () => {
    createRunMock.mockResolvedValue(created());
    queryMock.mockRejectedValue(new Error("General configuration is unavailable"));
    const bindJourneyBearer = vi.fn(async () => async () => "single-run-token");
    await launchJourneyRun({ ...DEPS, bindJourneyBearer }, { ...INPUT, waveId: "swarm" });
    await settle();
    expect(queryMock).not.toHaveBeenCalled();
    expect(ensureMock).not.toHaveBeenCalled();
    expect(createRunMock.mock.calls[0]?.[2]).toMatchObject({ runtimeVenue: "hosted" });
    expect(startRunMock).toHaveBeenCalledTimes(1);
  });

  it("ends an accepted run when permission for its runner cannot be established", async () => {
    createRunMock.mockResolvedValue(created());
    const bindJourneyBearer = vi.fn(async () => { throw new Error("Run grant unavailable"); });
    await expect(launchJourneyRun({ ...DEPS, bindJourneyBearer }, INPUT)).rejects.toThrow("Run grant unavailable");
    expect(finalizeMock).toHaveBeenCalledWith("https://convex.test", "run-jwt", expect.objectContaining({
      projectId: "proj_1", runId: "run_1", terminalStatus: "failed", errorCode: "report_run_lease_unavailable",
    }));
    expect(startRunMock).not.toHaveBeenCalled();
  });

  it("forwards a backend 4xx as a caller-facing error, not a 500", async () => {
    createRunMock.mockRejectedValue(
      new SwarmAgentError(400, "This journey has no hosts", "bad request")
    );

    await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
      status: 400,
    });
    expect(startRunMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, "UNAUTHORIZED"],
    // The one that means STOP. A wave of sibling launches reads this to give
    // up scheduling instead of firing N more requests against a spent quota.
    [402, "BILLING_LIMIT_REACHED"],
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "CONFLICT"],
    // The one that is RETRYABLE. Reading a quota rejection as invalid input
    // turns "wait and try again" into "this request can never work".
    [429, "RATE_LIMITED"],
    [422, "VALIDATION_ERROR"],
  ])(
    "maps a backend %i to %s, not a blanket validation error",
    async (status, code) => {
      // The status was always distinct; the CODE was not, and a client that
      // branches on `code` was told to go fix its request for a launch refused
      // on permissions or replaying a conflicting key.
      createRunMock.mockRejectedValue(
        new SwarmAgentError(status as number, "nope", "nope")
      );
      await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
        status,
        code,
      });
    }
  );

  it.each([
    [
      "v1 envelope",
      '{"error":{"code":"BILLING_LIMIT_REACHED","message":"Monthly credit limit reached."}}',
      "Monthly credit limit reached.",
    ],
    [
      "Convex structured data",
      '{"code":"SPEND_CAP","message":"Organization spend cap reached."}',
      "Organization spend cap reached.",
    ],
  ])(
    "unwraps a structured backend body (%s)",
    async (_label, body, expected) => {
      // `bodyText` is the RAW response. Rendering it puts a JSON envelope — or a
      // proxy's HTML error page — in front of the user.
      createRunMock.mockRejectedValue(new SwarmAgentError(402, body, "nope"));
      await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
        status: 402,
        code: "BILLING_LIMIT_REACHED",
        message: expected,
      });
    }
  );

  it("translates a no-model refusal to the same 409 Evals returns", async () => {
    // The shape the Convex HTTP action actually sends: its blanket catch wraps
    // the ConvexError data in an `invalid_request` 400. Swarm used to report
    // that as a VALIDATION_ERROR while Evals — through the same translator —
    // reports a 409 whose reason a caller can branch on.
    createRunMock.mockRejectedValue(
      new SwarmAgentError(
        400,
        JSON.stringify({
          ok: false,
          code: "invalid_request",
          error: {
            code: "ENV_MODEL_REQUIRED",
            message: 'Environment "Prod" has no model to run.',
            details: { environmentId: "env-1", hostId: "host-1" },
          },
        }),
        "nope"
      )
    );
    await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
      message: 'Environment "Prod" has no model to run.',
      details: {
        code: "ENV_MODEL_REQUIRED",
        reason: "environment_model_required",
        environmentId: "env-1",
        hostId: "host-1",
      },
    });
  });

  describe("a hosted harness target whose pinned image cannot boot", () => {
    // The backend refuses the whole launch (BB-56) through the same
    // `invalid_request` 400 wrapper as every other ConvexError.
    const refusal = (message: string) =>
      new SwarmAgentError(
        400,
        JSON.stringify({
          ok: false,
          code: "invalid_request",
          error: {
            code: "JOURNEY_TARGET_IMAGE_UNAVAILABLE",
            message,
            details: {
              environmentId: "env-1",
              hostName: "Claude Code",
              reason: "The selected computer environment is a personal draft.",
            },
          },
        }),
        "nope"
      );

    it("shows the backend's sentence, which names the target and the fix", async () => {
      const message =
        'Client "Claude Code" can\'t launch: The selected computer environment is a personal draft. Fix that computer image or remove this target, then launch again.';
      createRunMock.mockRejectedValue(refusal(message));
      await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
        status: 400,
        code: "VALIDATION_ERROR",
        message,
        details: {
          code: "JOURNEY_TARGET_IMAGE_UNAVAILABLE",
          environmentId: "env-1",
        },
      });
      expect(startRunMock).not.toHaveBeenCalled();
    });

    it("still names the fix when a long name pushes the sentence past the bound", async () => {
      createRunMock.mockRejectedValue(
        refusal(`Client "${"x".repeat(400)}" can't launch: draft.`)
      );
      const err = (await launchJourneyRun(DEPS, INPUT).catch((e) => e)) as {
        message: string;
      };
      expect(err.message).not.toBe("This journey can't be launched.");
      expect(err.message).toMatch(/computer image that can't boot/);
      expect(err.message).toMatch(/remove the target/);
    });
  });

  it("preserves structured backend details without trusting them as the message", async () => {
    createRunMock.mockRejectedValue(
      new SwarmAgentError(
        402,
        JSON.stringify({
          error: {
            code: "BILLING_LIMIT_REACHED",
            message: "Monthly credit limit reached.",
            details: { plan: "free", resetsAt: "2026-09-01T00:00:00Z" },
          },
        }),
        "nope"
      )
    );

    await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
      code: "BILLING_LIMIT_REACHED",
      message: "Monthly credit limit reached.",
      details: { plan: "free", resetsAt: "2026-09-01T00:00:00Z" },
    });
  });

  it("drops an ARRAY-shaped details rather than spreading it into index keys", async () => {
    // `typeof [] === "object"`, and spreading an array yields `{"0": …}` —
    // index keys masquerading as structured metadata on the way to a client
    // that branches on `details.plan`. A list is not a details bag.
    createRunMock.mockRejectedValue(
      new SwarmAgentError(
        402,
        JSON.stringify({
          error: {
            code: "BILLING_LIMIT_REACHED",
            message: "Monthly credit limit reached.",
            details: ["free", "2026-09-01T00:00:00Z"],
          },
        }),
        "nope"
      )
    );

    const err = (await launchJourneyRun(DEPS, INPUT).catch((e) => e)) as {
      details?: Record<string, unknown>;
      message: string;
    };
    // The list is dropped whole — no index keys survive into the bag.
    expect(err.details).not.toHaveProperty("0");
    // A bad `details` invalidates only ITSELF: the message survives, and so
    // does the `code`, which is a sibling field rather than part of the bag.
    expect(err.details).toEqual({ code: "BILLING_LIMIT_REACHED" });
    expect(err.message).toBe("Monthly credit limit reached.");
  });

  it("forwards the backend `code` so a caller can branch on the reason", async () => {
    // The message is bounded and prose-shaped by design, so it is the wrong
    // thing to branch on. Without the code, "this environment has no model"
    // is indistinguishable from a transient resolution failure.
    createRunMock.mockRejectedValue(
      new SwarmAgentError(
        409,
        JSON.stringify({
          code: "ENV_MODEL_REQUIRED",
          message: "Environment has no model to run.",
          details: { environmentId: "env-1" },
        }),
        "nope"
      )
    );

    await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
      message: "Environment has no model to run.",
      details: { environmentId: "env-1", code: "ENV_MODEL_REQUIRED" },
    });
  });

  it("keeps a DOMAIN `code` from details over the envelope's transport code", async () => {
    // A response can carry both: an envelope code naming how the call failed
    // and a details code naming what the platform refused. The domain one is
    // the branchable half, so the envelope's must not overwrite it — it only
    // fills the gap when details has no code of its own.
    createRunMock.mockRejectedValue(
      new SwarmAgentError(
        409,
        JSON.stringify({
          code: "UPSTREAM_ERROR",
          message: "Environment has no model to run.",
          details: { environmentId: "env-1", code: "ENV_MODEL_REQUIRED" },
        }),
        "nope"
      )
    );

    await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
      details: { environmentId: "env-1", code: "ENV_MODEL_REQUIRED" },
    });
  });

  it("falls back when a structured message is unsafe or oversized", async () => {
    createRunMock.mockRejectedValue(
      new SwarmAgentError(
        402,
        JSON.stringify({ error: { message: "x".repeat(1000) } }),
        "nope"
      )
    );

    await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
      status: 402,
      message: "This launch would exceed your organization's credit limit.",
    });
  });

  it.each([
    ["an HTML error page", "<html><body>502 Bad Gateway</body></html>"],
    ["a multi-line stack trace", "Error: boom\n  at thing (file.js:1:1)"],
    ["an oversized blob", "x".repeat(1000)],
    ["an empty body", ""],
    // A leading brace that does not parse is a BROKEN ENVELOPE, not a
    // sentence — echoing the fragment would show braces.
    ["a truncated JSON body", "{"],
    ["a JSON body with no message", '{"code":"NOPE"}'],
    // The structured branch is held to the SAME policy as the plain one: an
    // envelope is no more trustworthy about what it carries.
    [
      "an oversized structured message",
      JSON.stringify({ error: { message: "x".repeat(1000) } }),
    ],
    [
      "a markup-bearing structured message",
      JSON.stringify({ message: "<script>alert(1)</script>" }),
    ],
    // A string `error` is held to the same policy as an object's message.
    ["an oversized string error", JSON.stringify({ error: "x".repeat(1000) })],
    [
      "a markup-bearing string error",
      JSON.stringify({ error: "<script>alert(1)</script>" }),
    ],
    [
      "a multi-line structured message",
      JSON.stringify({ error: { message: "boom\n  at thing" } }),
    ],
    // `\n` is not the only character a renderer breaks a line on, and `trim`
    // only strips these at the ends. A body carrying one in the MIDDLE renders
    // as several lines in a toast, so it fails the single-sentence shape too.
    ["a carriage-return body", "Error: boom\r  at thing (file.js:1:1)"],
    ["a U+2028 line-separator body", "Error: boom\u2028  at thing"],
    ["a U+2029 paragraph-separator body", "Error: boom\u2029  at thing"],
    // Looks inert in a string, but the toast renders `white-space: pre-wrap`
    // and CSS Text turns U+000C into a segment break just like U+000D.
    ["a form-feed body", "Error: boom\f  at thing"],
    [
      "a U+2028 structured message",
      JSON.stringify({ error: { message: "boom\u2028  at thing" } }),
    ],
  ])("never shows %s", async (_label, body) => {
    createRunMock.mockRejectedValue(new SwarmAgentError(402, body, "nope"));
    await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
      status: 402,
      message: "This launch would exceed your organization's credit limit.",
    });
  });

  it("keeps a plain sentence the backend wrote for a human", async () => {
    // The useful case, and the reason the filter is a shape test rather than a
    // blanket refusal to echo the body.
    createRunMock.mockRejectedValue(
      new SwarmAgentError(400, "journey exceeds the maximum host count", "nope")
    );
    await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
      status: 400,
      message: "journey exceeds the maximum host count",
    });
  });

  it("keeps the sentence of a body whose `error` is a plain string", async () => {
    // The run route answers a refusal written as a bare string this way, and a
    // member who creates a run for a stopped swarm run is told why.
    createRunMock.mockRejectedValue(
      new SwarmAgentError(
        400,
        JSON.stringify({
          ok: false,
          code: "invalid_request",
          error: "This swarm run was stopped. Resume it to start the rest.",
        }),
        "nope"
      )
    );
    await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
      status: 400,
      message: "This swarm run was stopped. Resume it to start the rest.",
    });
  });

  it("does NOT swallow a backend 5xx into a 4xx", async () => {
    // A 400 tells the caller to change something. An upstream fault is not
    // theirs to fix, and dressing it as one sends them looking at their own
    // journey config during an incident.
    createRunMock.mockRejectedValue(
      new SwarmAgentError(503, "upstream down", "upstream down")
    );

    await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
      status: 503,
    });
  });

  it("rejects a hostless snapshot AFTER create — and the run row is the cost", async () => {
    // Documenting the one place the ordering rule is violated by necessity:
    // only the create knows the pinned host set, so this check cannot happen
    // earlier. The run row exists and the stale-run cron reaps it; what must
    // not happen is starting a runner over zero hosts.
    createRunMock.mockResolvedValue(created({ snapshot: { hosts: [] } }));

    await expect(launchJourneyRun(DEPS, INPUT)).rejects.toMatchObject({
      status: 400,
    });
    expect(startRunMock).not.toHaveBeenCalled();
  });

  it("does not reject when the detached runner fails", async () => {
    // The caller already has its 202. A runner failure is logged, not thrown:
    // there is nobody left to tell, and an unhandled rejection here would take
    // the process down.
    createRunMock.mockResolvedValue(created());
    startRunMock.mockRejectedValue(new Error("runner exploded"));

    await expect(launchJourneyRun(DEPS, INPUT)).resolves.toMatchObject({
      runId: "run_1",
    });
    await settle();
  });

  it.each([undefined, "", "wave_9"])(
    "bills a launch with wave %s by run kind",
    async (waveId) => {
      createRunMock.mockResolvedValue(created());
      await launchJourneyRun(DEPS, { ...INPUT, waveId });
      expect(createRunMock.mock.calls[0][2]).toMatchObject({
        kind: waveId ? "swarm" : "user_testing",
      });
    },
  );

  it("passes the wave id and environment fan-out through to the create", async () => {
    createRunMock.mockResolvedValue(created());

    await launchJourneyRun(DEPS, {
      ...INPUT,
      waveId: "wave_9",
      environmentIds: ["env_1", "env_2"],
    });

    expect(createRunMock.mock.calls[0]![2]).toMatchObject({
      // `waveId` is the PUBLIC name; the backend still calls it
      // `swarmRunGroupId`, and this is the one place that translation happens.
      swarmRunGroupId: "wave_9",
      environmentIds: ["env_1", "env_2"],
    });
  });
});

it.each([undefined, "codex", "claude-code"].flatMap(harness => [false, true].map(environment => ({ harness, environment }))))("only checks local readiness for $harness with environment=$environment", async ({ harness, environment }) => {
  const original = queryMock.getMockImplementation()!;
  queryMock.mockImplementation(async (name: string, ...args: any[]) => name === "hosts:getHost" ? { config: { harness } } : original(name, ...args));
  createRunMock.mockResolvedValue(created());
  await launchJourneyRun(DEPS, { ...INPUT, waveId: "wave-1", ...(environment ? { environmentIds: ["env_1"] } : {}) });
  const local = harness === "claude-code" || harness === "codex";
  expect(localMock).toHaveBeenCalledTimes(local ? 1 : 0);
  expect(ensureMock).toHaveBeenCalledTimes(local ? 1 : 0);
  if (local) expect(ensureMock).toHaveBeenCalledWith(expect.objectContaining({ harnessId: harness }));
  expect(createRunMock.mock.calls[0][2].runtimeVenue).toBe(local ? "local" : "hosted");
  // The launch declares exactly the harnesses it will run locally.
  expect(createRunMock.mock.calls[0][2].localHarnessIds).toEqual(local ? [harness] : undefined);
  await settle();
});

it("keeps a harness this runner cannot run unattended out of the local set", async () => {
  const original = queryMock.getMockImplementation()!;
  let call = 0;
  queryMock.mockImplementation(async (name: string, ...args: any[]) =>
    name === "hosts:getHost" ? { config: { harness: call++ === 0 ? "claude-code" : "codex" } } : original(name, ...args));
  localMock.mockImplementation(async (harness: string) => harness === "claude-code");
  createRunMock.mockResolvedValue(created());
  await launchJourneyRun(DEPS, { ...INPUT, waveId: "wave-1", environmentIds: ["env_1", "env_2"] });
  expect(createRunMock.mock.calls[0][2]).toMatchObject({ runtimeVenue: "local", localHarnessIds: ["claude-code"] });
  localMock.mockResolvedValue(true);
  await settle();
});

describe("frozen execution budgets", () => {
  const FROZEN = {
    turnTimeoutMs: 360_000,
    unitTimeoutMs: 300_000,
    runTimeoutMs: 7_200_000,
    turnRetries: 2,
    sources: {
      turnTimeoutMs: "default",
      unitTimeoutMs: "authored",
      runTimeoutMs: "default",
      turnRetries: "default",
    },
  };
  const withBudgets = (executionBudgets: unknown) =>
    created({
      snapshot: { ...created().snapshot, executionBudgets },
    });

  it("hands the runner the budgets the backend froze, captured once", async () => {
    const launched = withBudgets({ ...FROZEN });
    createRunMock.mockResolvedValue(launched);

    await launchJourneyRun(DEPS, INPUT);
    await settle();
    // Nothing after launch reaches a running run's clocks: the runner holds
    // its own copy, and claims and heartbeats carry no budgets at all.
    (launched.snapshot as { executionBudgets: { runTimeoutMs: number } })
      .executionBudgets.runTimeoutMs = 1;

    expect(startRunMock.mock.calls[0]![0].budgets).toEqual(FROZEN);
  });

  it("starts the runner on its own defaults when the backend froze none", async () => {
    createRunMock.mockResolvedValue(created());

    await launchJourneyRun(DEPS, INPUT);
    await settle();

    expect(startRunMock.mock.calls[0]![0]).not.toHaveProperty("budgets");
  });

  it("refuses unreadable budgets, closes the created run, and starts no runner", async () => {
    createRunMock.mockResolvedValue(withBudgets({ ...FROZEN, unitTimeoutMs: 0 }));
    finalizeMock.mockResolvedValue(undefined);

    const error = await launchJourneyRun(DEPS, INPUT).catch((e) => e);
    await settle();

    expect(error).toMatchObject({ status: 409, code: "CONFLICT" });
    expect(finalizeMock).toHaveBeenCalledWith("https://convex.test", "run-jwt", {
      projectId: "proj_1",
      runId: "run_1",
      terminalStatus: "failed",
      errorCode: "invalid_execution_budgets",
      errorMessage: error.message,
    });
    expect(startRunMock).not.toHaveBeenCalled();
  });

  it.each([
    ["closing the run fails", DEPS, 1],
    ["no run bearer can be minted", { ...DEPS, getRunBearer: () => Promise.reject(new Error("mint failed")) }, 0],
  ])("still refuses when %s", async (_label, deps, closes) => {
    createRunMock.mockResolvedValue(withBudgets({ ...FROZEN, extraClockMs: 1 }));
    finalizeMock.mockRejectedValue(new Error("backend unavailable"));

    await expect(launchJourneyRun(deps, INPUT)).rejects.toMatchObject({
      status: 409,
    });
    await settle();
    expect(finalizeMock).toHaveBeenCalledTimes(closes);
    expect(startRunMock).not.toHaveBeenCalled();
  });
});

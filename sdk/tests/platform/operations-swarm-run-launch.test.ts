import { describe, expect, it, vi } from "vitest";
import {
  PlatformApiClient,
  derivePermalinksFor,
  launchSwarmRunKeyedInput,
  launchSwarmRunOperation,
  planSwarmRunOperation,
  resumeSwarmRunOperation,
  stopSwarmRunOperation,
} from "../../src/platform/index.js";

const PROJECT = {
  id: "project-1",
  name: "Acme",
  description: null,
  icon: null,
  organizationId: "org-a",
  visibility: null,
  createdAt: 1,
  updatedAt: 2,
};

const LAUNCH = {
  swarmRunId: "sr_new",
  swarmId: null,
  sourceSwarmRunId: "sr_old",
  state: "launching",
  createdAt: 10,
  goals: [
    { goalId: "goal-1", launchKey: "k-1", status: "started", runId: "run-1" },
    { goalId: "goal-2", launchKey: "k-2", status: "pending" },
  ],
};

const LAUNCHED = {
  swarmRunId: "sr_new",
  launch: LAUNCH,
  plan: {
    sessionTotal: 6,
    goals: [{ goalId: "goal-1", name: "Buy a thing", sessionCount: 6 }],
  },
};

const SWARM_RUNS = "/api/v1/projects/project-1/swarm-runs";

type Sent = { url: URL; method: string; headers: Headers; body: unknown };

/** A client whose API answers from `routes`, recording every request. */
function clientWith(routes: Record<string, unknown>) {
  const sent: Sent[] = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/projects")) {
      return Response.json({ items: [PROJECT] });
    }
    sent.push({
      url,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const body = routes[url.pathname];
    if (body === undefined) throw new Error(`unexpected ${url.pathname}`);
    return Response.json(body, { status: 202 });
  });
  const client = new PlatformApiClient({
    baseUrl: "https://api.test/api/v1",
    getAuth: () => "t",
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { client, sent };
}

const CONTEXT = { signal: new AbortController().signal };
const APP = { appOrigin: "https://app.mcpjam.com" };

describe("launch_swarm_run", () => {
  it("accepts request limits through the keyed MCP input and carries them to launch", async () => {
    const mcpTraffic = { requestsPerMinute: 120, backoff: false };
    const launch = { ...LAUNCH, mcpTraffic };
    const { client, sent } = clientWith({
      [SWARM_RUNS]: { ...LAUNCHED, launch },
    });
    const input = launchSwarmRunKeyedInput.parse({
      swarm: "s",
      idempotencyKey: "key",
      mcpTraffic,
    });
    const result = await launchSwarmRunOperation.execute(input, {
      client,
      ...CONTEXT,
    });
    expect(sent[0]?.body).toEqual({ swarm: "s", mcpTraffic });
    expect(result.launch.mcpTraffic).toEqual(mcpTraffic);
  });

  it("posts the request, with its key in the Idempotency-Key header", async () => {
    const { client, sent } = clientWith({ [SWARM_RUNS]: LAUNCHED });
    const input = {
      swarm: "swarm-1",
      goalIds: ["goal-1"],
      iterations: 2,
      idempotencyKey: "key-1",
    };
    const result = await launchSwarmRunOperation.execute(input, {
      client,
      ...CONTEXT,
    });

    expect(result).toEqual({
      project: expect.objectContaining({ id: "project-1" }),
      ...LAUNCHED,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.method).toBe("POST");
    expect(sent[0]!.headers.get("idempotency-key")).toBe("key-1");
    // The key travels once, in the header; the body is what launches.
    expect(sent[0]!.body).toEqual({
      swarm: "swarm-1",
      goalIds: ["goal-1"],
      iterations: 2,
    });
    expect(
      derivePermalinksFor(launchSwarmRunOperation, result, input, APP)
    ).toEqual([
      expect.objectContaining({
        url: "https://app.mcpjam.com/swarms/sr_new?project=project-1",
      }),
    ]);
  });

  it("is a spend, and only the MCP form requires the key", () => {
    expect(launchSwarmRunOperation.risk).toBe("spend");
    expect(launchSwarmRunOperation.readOnly).toBe(false);
    const request = { swarmRun: "sr_old" };
    expect(launchSwarmRunOperation.inputSchema.safeParse(request).success).toBe(
      true
    );
    expect(launchSwarmRunKeyedInput.safeParse(request).success).toBe(false);
    expect(
      launchSwarmRunKeyedInput.safeParse({ ...request, idempotencyKey: "k" })
        .success
    ).toBe(true);
  });

  it("refuses bounds the backend would refuse, before any request", () => {
    for (const request of [
      { swarmRun: "sr", iterations: 6 },
      { swarmRun: "sr", environmentIds: Array.from({ length: 11 }, String) },
      { goals: [] },
      { swarmRun: "sr", idempotencyKey: "x".repeat(201) },
    ]) {
      expect(
        launchSwarmRunOperation.inputSchema.safeParse(request).success,
        JSON.stringify(request)
      ).toBe(false);
    }
  });
});

describe("plan_swarm_run", () => {
  it("never previews a two-model compose request as the saved targets", async () => {
    const input = {
      swarm: "s",
      compose: { client: "client", server: "tools", models: ["a", "b"] },
    };
    expect(planSwarmRunOperation.inputSchema.safeParse(input).success).toBe(
      false
    );
    const { client, sent } = clientWith({});
    await expect(
      planSwarmRunOperation.execute(input, { client, ...CONTEXT })
    ).rejects.toThrow(/compose/);
    expect(sent).toHaveLength(0);
  });

  it("posts the same request to the plan route and returns the plan", async () => {
    const plan = {
      swarmId: null,
      sourceSwarmRunId: "sr_old",
      goals: [
        {
          goalId: "goal-1",
          originalGoalId: "goal-1",
          sourceRunId: "run-1",
          name: "Buy a thing",
          iterations: 3,
          environmentIds: ["env-1", "env-2"],
          targetCount: 2,
          sessionCount: 6,
        },
      ],
      problems: [],
      sessionTotal: 6,
      mcpTraffic: { requestsPerMinute: 120, backoff: true },
      funding: { supported: true, sponsored: 2, credits: 4 },
    };
    const { client, sent } = clientWith({ [`${SWARM_RUNS}/plan`]: plan });
    const result = await planSwarmRunOperation.execute(
      {
        swarmRun: "sr_old",
        iterations: 3,
        mcpTraffic: { requestsPerMinute: 120 },
      },
      { client, ...CONTEXT }
    );

    expect(result).toEqual({
      project: expect.objectContaining({ id: "project-1" }),
      ...plan,
    });
    expect(sent[0]!.method).toBe("POST");
    expect(sent[0]!.body).toEqual({
      swarmRun: "sr_old",
      iterations: 3,
      mcpTraffic: { requestsPerMinute: 120 },
    });
    expect(planSwarmRunOperation.readOnly).toBe(true);
    // A plan has no key: it writes nothing to replay.
    expect(planSwarmRunOperation.inputSchema.safeParse({}).success).toBe(true);
    expect(
      Object.keys(
        (planSwarmRunOperation.inputSchema as unknown as { shape: object })
          .shape
      )
    ).not.toContain("idempotencyKey");
  });
});

describe("stop_swarm_run and resume_swarm_run", () => {
  it("stops the swarm run named, escaping its id into the path", async () => {
    const stopped = {
      swarmRunId: "sr/1",
      launch: { ...LAUNCH, state: "stopped" },
      runs: [{ runId: "run-1", goalId: "goal-1", outcome: "stopped" }],
    };
    const { client, sent } = clientWith({
      [`${SWARM_RUNS}/sr%2F1/stop`]: stopped,
    });
    const result = await stopSwarmRunOperation.execute(
      { swarmRun: "sr/1" },
      { client, ...CONTEXT }
    );
    expect(result).toEqual({
      project: expect.objectContaining({ id: "project-1" }),
      ...stopped,
    });
    expect(sent[0]!.method).toBe("POST");
    expect(sent[0]!.body).toBeUndefined();
    expect(stopSwarmRunOperation.risk).toBe("destructive");
  });

  it("resumes the swarm run named and links it", async () => {
    const { client, sent } = clientWith({
      [`${SWARM_RUNS}/sr_new/resume`]: { swarmRunId: "sr_new", launch: LAUNCH },
    });
    const input = { swarmRun: "sr_new" };
    const result = await resumeSwarmRunOperation.execute(input, {
      client,
      ...CONTEXT,
    });
    expect(result.launch.state).toBe("launching");
    expect(sent[0]!.method).toBe("POST");
    expect(resumeSwarmRunOperation.risk).toBe("spend");
    expect(
      derivePermalinksFor(resumeSwarmRunOperation, result, input, APP)
    ).toEqual([
      expect.objectContaining({
        url: "https://app.mcpjam.com/swarms/sr_new?project=project-1",
      }),
    ]);
  });
});

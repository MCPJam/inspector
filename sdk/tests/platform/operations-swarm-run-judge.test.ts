import { describe, expect, it, vi } from "vitest";
import {
  PlatformApiClient,
  derivePermalinksFor,
  requestSwarmRunJudgeOperation,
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

const JUDGE = "/api/v1/projects/project-1/swarm-runs/sr_1/judge";

/** A client whose judge route answers `reply`, recording each body sent. */
function clientWith(reply: unknown) {
  const bodies: unknown[] = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/projects")) {
      return Response.json({ items: [PROJECT] });
    }
    if (url.pathname !== JUDGE) throw new Error(`unexpected ${url.pathname}`);
    expect(init?.method).toBe("POST");
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json(reply, { status: 202 });
  });
  const client = new PlatformApiClient({
    baseUrl: "https://api.test/api/v1",
    getAuth: () => "t",
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { client, bodies };
}

const CONTEXT = { signal: new AbortController().signal };

describe("request_swarm_run_judge", () => {
  it("asks for every session without a verdict when none is named", async () => {
    const reply = {
      swarmRunId: "sr_1",
      projectId: "project-1",
      status: "pending",
    };
    const { client, bodies } = clientWith(reply);
    const input = { swarmRun: "sr_1" };
    const result = await requestSwarmRunJudgeOperation.execute(input, {
      client,
      ...CONTEXT,
    });

    expect(bodies).toEqual([{}]);
    expect(result).toEqual({
      project: expect.objectContaining({ id: "project-1" }),
      ...reply,
    });
    expect(
      derivePermalinksFor(requestSwarmRunJudgeOperation, result, input, {
        appOrigin: "https://app.mcpjam.com",
      })
    ).toEqual([
      expect.objectContaining({
        url: "https://app.mcpjam.com/swarms/sr_1?project=project-1",
      }),
    ]);
  });

  it("refuses a blank judge model before sending anything", async () => {
    const { client, bodies } = clientWith({});
    await expect(
      requestSwarmRunJudgeOperation.execute(
        { swarmRun: "sr_1", model: "  " },
        { client, ...CONTEXT }
      )
    ).rejects.toThrow(/judge model is blank/);
    expect(bodies).toEqual([]);
  });

  it("sends named sessions and a judge, and returns the ones skipped", async () => {
    const reply = {
      swarmRunId: "sr_1",
      projectId: "project-1",
      status: "pending",
      skipped: [{ sessionId: "s2", reason: "has_verdict" }],
    };
    const { client, bodies } = clientWith(reply);
    const result = await requestSwarmRunJudgeOperation.execute(
      { swarmRun: "sr_1", sessions: ["s1", "s2"], model: "openai/gpt-5.4" },
      { client, ...CONTEXT }
    );

    expect(bodies).toEqual([
      { sessionIds: ["s1", "s2"], model: "openai/gpt-5.4" },
    ]);
    expect(result.skipped).toEqual(reply.skipped);
  });

  it("is a spend, and refuses what the API would refuse before a request", () => {
    expect(requestSwarmRunJudgeOperation.risk).toBe("spend");
    expect(requestSwarmRunJudgeOperation.readOnly).toBe(false);
    for (const input of [
      {},
      { swarmRun: "sr", sessions: [] },
      { swarmRun: "sr", sessions: Array.from({ length: 201 }, String) },
      { swarmRun: "sr", model: " " },
    ]) {
      expect(
        requestSwarmRunJudgeOperation.inputSchema.safeParse(input).success,
        JSON.stringify(input)
      ).toBe(false);
    }
  });
});

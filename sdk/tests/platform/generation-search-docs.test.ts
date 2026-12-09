import { describe, expect, it, vi } from "vitest";
import {
  PlatformApiClient,
  PlatformApiError,
  generateGoalsOperation,
  generatePersonasOperation,
} from "../../src/platform/index.js";

/**
 * `searchDocs` on generation (KES-1221): the operations ask for the docs
 * search unless told not to, and a request that asks for it waits at least
 * 200 s whatever the client's default.
 */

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

function clientWith(answer: (init?: RequestInit) => Promise<Response>) {
  const bodies: Record<string, unknown>[] = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    if (new URL(String(input)).pathname.endsWith("/projects")) {
      return Response.json({ items: [PROJECT] });
    }
    bodies.push(JSON.parse(String(init?.body)));
    return answer(init);
  });
  const client = new PlatformApiClient({
    baseUrl: "https://api.example.com/api/v1",
    getAuth: () => "sk_test_token",
    fetch: fetchMock as unknown as typeof fetch,
    timeoutMs: 20,
  });
  return { client, bodies };
}

/** Answers after `ms`, or rejects when the request is aborted first. */
const answerAfter = (ms: number) => (init?: RequestInit) =>
  new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(
      () => resolve(Response.json({ journeys: [] })),
      ms
    );
    init?.signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("aborted", "AbortError"));
    });
  });

const goalsInput = {
  project: "project-1",
  environmentId: "env-1",
  persona: { name: "Ada", role: "buyer" },
};

describe("generation operations — searchDocs", () => {
  it("ask for the docs search by default", async () => {
    const { client, bodies } = clientWith(async () =>
      Response.json({ journeys: [] })
    );
    const signal = new AbortController().signal;

    await generateGoalsOperation.execute(goalsInput, { client, signal });
    await generatePersonasOperation.execute(
      { project: "project-1", environmentId: "env-1" },
      { client, signal }
    );

    expect(bodies.map((body) => body.searchDocs)).toEqual([true, true]);
  });

  it("send searchDocs: false when asked not to search", async () => {
    const { client, bodies } = clientWith(async () =>
      Response.json({ journeys: [] })
    );
    const signal = new AbortController().signal;

    await generateGoalsOperation.execute(
      { ...goalsInput, searchDocs: false },
      { client, signal }
    );

    expect(bodies[0]!.searchDocs).toBe(false);
  });
});

describe("PlatformApiClient — docs search wait", () => {
  it("waits past the client default when the request searches the docs", async () => {
    const { client } = clientWith(answerAfter(60));

    await expect(
      client.generateGoals({
        projectId: "project-1",
        environmentId: "env-1",
        persona: { name: "Ada", role: "buyer" },
        searchDocs: true,
      })
    ).resolves.toEqual({ journeys: [] });
  });

  it("keeps the client default for a request that does not search", async () => {
    const { client } = clientWith(answerAfter(60));

    const error = await client
      .generatePersonas({
        projectId: "project-1",
        environmentId: "env-1",
        searchDocs: false,
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PlatformApiError);
    expect((error as PlatformApiError).code).toBe("TIMEOUT");
  });
});

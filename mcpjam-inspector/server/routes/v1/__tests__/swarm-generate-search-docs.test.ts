import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

/**
 * `searchDocs` on the v1 generation routes (KES-1221). The v1 routes accept
 * it and forward it; the web routes the app calls do not, so the app keeps
 * today's generation until the field is documented.
 */

const { personaMock, batchMock, journeysMock } = vi.hoisted(() => ({
  personaMock: vi.fn(),
  batchMock: vi.fn(),
  journeysMock: vi.fn(),
}));

vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-jwt",
}));

vi.mock("../../../services/swarm-generate.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../services/swarm-generate.js")
  >("../../../services/swarm-generate.js");
  return {
    ...actual,
    generateSwarmPersona: (...args: unknown[]) => personaMock(...args),
    generateSwarmPersonaBatch: (...args: unknown[]) => batchMock(...args),
    generateSwarmJourneys: (...args: unknown[]) => journeysMock(...args),
  };
});

import swarmGenerateV1 from "../swarm-generate.js";
import { v1OnError } from "../envelope.js";

const PROJECT = "projaxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const ORIGINAL_CONVEX_HTTP_URL = process.env.CONVEX_HTTP_URL;

function post(path: string, body: unknown) {
  const app = new Hono();
  app.onError(v1OnError);
  app.route("/api/v1", swarmGenerateV1);
  return app.request(`/api/v1/projects/${PROJECT}${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  });
}

const goalsBody = {
  serverAttachmentId: "att-1",
  persona: { name: "P", role: "R" },
};

beforeEach(() => {
  process.env.CONVEX_HTTP_URL = "https://test-deployment.convex.site";
  personaMock.mockReset();
  batchMock.mockReset();
  journeysMock.mockReset();
});

afterEach(() => {
  if (ORIGINAL_CONVEX_HTTP_URL === undefined)
    delete process.env.CONVEX_HTTP_URL;
  else process.env.CONVEX_HTTP_URL = ORIGINAL_CONVEX_HTTP_URL;
});

describe("v1 generation routes — searchDocs", () => {
  it("forwards searchDocs from the goals route", async () => {
    journeysMock.mockResolvedValue({
      journeys: [{ goal: "g", sources: [{ url: "https://docs.acme.com/a" }] }],
      grounding: { mode: "docs_search", product: "Acme" },
    });

    const res = await post("/goals/generate", {
      ...goalsBody,
      searchDocs: true,
    });

    expect(res.status).toBe(200);
    expect(journeysMock.mock.calls[0]![2]).toMatchObject({ searchDocs: true });
    const json = (await res.json()) as Record<string, any>;
    expect(JSON.stringify(json)).toContain("docs_search");
    expect(JSON.stringify(json)).toContain("https://docs.acme.com/a");
  });

  it("forwards searchDocs: false, and sends nothing when it is absent", async () => {
    journeysMock.mockResolvedValue({ journeys: [{ goal: "g" }] });

    await post("/goals/generate", { ...goalsBody, searchDocs: false });
    await post("/goals/generate", goalsBody);

    expect(journeysMock.mock.calls[0]![2]).toMatchObject({ searchDocs: false });
    expect(journeysMock.mock.calls[1]![2]).not.toHaveProperty("searchDocs");
  });

  it("forwards searchDocs from both persona shapes", async () => {
    personaMock.mockResolvedValue({
      persona: { name: "P", role: "R" },
      journeys: [{ goal: "g" }],
    });
    batchMock.mockResolvedValue({ personas: [] });

    await post("/personas/generate", {
      serverAttachmentId: "att-1",
      searchDocs: true,
    });
    await post("/personas/generate", {
      serverAttachmentId: "att-1",
      personaCount: 2,
      searchDocs: true,
    });

    expect(personaMock.mock.calls[0]![2]).toMatchObject({ searchDocs: true });
    expect(batchMock.mock.calls[0]![2]).toMatchObject({
      searchDocs: true,
      personaCount: 2,
    });
  });

  it("refuses a searchDocs that is not a boolean", async () => {
    const res = await post("/goals/generate", {
      ...goalsBody,
      searchDocs: "yes",
    });

    expect(res.status).toBe(400);
    expect(journeysMock).not.toHaveBeenCalled();
  });
});

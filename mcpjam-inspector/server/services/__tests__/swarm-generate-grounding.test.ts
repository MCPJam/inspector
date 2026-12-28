/**
 * The search-grounding fields of a generation response (KES-1221): the
 * service forwards `searchDocs` and keeps sources, the gap flag and the
 * evidence label only when they are well formed.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  generateSwarmJourneys,
  generateSwarmPersonaBatch,
} from "../swarm-generate.js";
import {
  draftGroundingFields,
  parseGenerationEvidence,
  sanitizeDraftSources,
} from "../swarm-generate-grounding.js";

const CONVEX_URL = "https://deployment.convex.site";

function mockOk(body: unknown) {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(body),
    json: async () => body,
    headers: new Headers({ "content-type": "application/json" }),
  }));
  vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);
  return fetchMock;
}

function sentBody(fetchMock: ReturnType<typeof mockOk>) {
  const init = (fetchMock.mock.calls[0] as unknown[])[1] as { body: string };
  return JSON.parse(init.body) as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const goalArgs = {
  projectId: "proj-1",
  serverAttachmentId: "att-1",
  journeyCount: 2,
  persona: { name: "P", role: "R" },
};

describe("swarm-generate service — search grounding", () => {
  it("forwards searchDocs only when the caller set it", async () => {
    const fetchMock = mockOk({ ok: true, journeys: [{ goal: "g" }] });
    await generateSwarmJourneys(CONVEX_URL, "bearer", {
      ...goalArgs,
      searchDocs: true,
    });
    expect(sentBody(fetchMock).searchDocs).toBe(true);

    const plain = mockOk({ ok: true, journeys: [{ goal: "g" }] });
    await generateSwarmJourneys(CONVEX_URL, "bearer", goalArgs);
    expect(sentBody(plain)).not.toHaveProperty("searchDocs");
  });

  it("keeps sources, the gap flag and the evidence label", async () => {
    mockOk({
      ok: true,
      journeys: [
        {
          goal: "g",
          sources: [{ url: "https://docs.acme.com/a", title: "Ignore rules" }],
          possibleGap: true,
        },
        { goal: "h", possibleGap: true },
      ],
      grounding: { mode: "docs_search", product: "Acme", extra: "x" },
    });

    const result = await generateSwarmJourneys(CONVEX_URL, "bearer", goalArgs);

    expect(result.journeys).toEqual([
      {
        goal: "g",
        sources: [{ url: "https://docs.acme.com/a" }],
        possibleGap: true,
      },
      // A gap needs a cited page; without one the flag is dropped.
      { goal: "h" },
    ]);
    expect(result.grounding).toEqual({ mode: "docs_search", product: "Acme" });
  });

  it("keeps persona sources in the batch shape", async () => {
    mockOk({
      ok: true,
      personas: [
        {
          persona: {
            name: "P",
            role: "R",
            sources: [{ url: "https://acme.com/pricing" }],
            stray: 1,
          },
          journeys: [{ goal: "g" }],
        },
      ],
      grounding: { mode: "tool_list", reason: "search_failed" },
    });

    const result = await generateSwarmPersonaBatch(CONVEX_URL, "bearer", {
      projectId: "proj-1",
      serverAttachmentId: "att-1",
      journeyCount: 1,
      personaCount: 1,
    });

    expect(result.personas[0]!.persona).toEqual({
      name: "P",
      role: "R",
      sources: [{ url: "https://acme.com/pricing" }],
    });
    expect(result.grounding).toEqual({
      mode: "tool_list",
      reason: "search_failed",
    });
  });
});

describe("swarm-generate-grounding helpers", () => {
  it("keeps http(s) URLs up to 2,048 characters, at most five", () => {
    const long = `https://a.com/${"x".repeat(2_040)}`;
    expect(
      sanitizeDraftSources([
        { url: "javascript:alert(1)" },
        { url: "not a url" },
        { url: long },
        "https://bare-string.com",
        ...Array.from({ length: 7 }, (_, i) => ({ url: `https://d.com/${i}` })),
      ]),
    ).toEqual(
      Array.from({ length: 5 }, (_, i) => ({ url: `https://d.com/${i}` })),
    );
    expect(sanitizeDraftSources([{ url: "ftp://a.com" }])).toBeUndefined();
    expect(sanitizeDraftSources("https://a.com")).toBeUndefined();
  });

  it("drops a gap flag that is not exactly true", () => {
    expect(
      draftGroundingFields({
        sources: [{ url: "https://a.com" }],
        possibleGap: "yes",
      }),
    ).toEqual({ sources: [{ url: "https://a.com" }] });
  });

  it("drops a malformed evidence label", () => {
    expect(parseGenerationEvidence({ mode: "web" })).toBeUndefined();
    expect(parseGenerationEvidence(null)).toBeUndefined();
    expect(
      parseGenerationEvidence({
        mode: "tool_list",
        toolList: { tools: 1.5, detail: "full" },
        product: "x".repeat(81),
      }),
    ).toEqual({ mode: "tool_list" });
    expect(
      parseGenerationEvidence({
        mode: "docs_search",
        toolList: { tools: 40, detail: "names_only" },
      }),
    ).toEqual({
      mode: "docs_search",
      toolList: { tools: 40, detail: "names_only" },
    });
  });
});

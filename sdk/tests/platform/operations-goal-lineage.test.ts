import { describe, expect, it, vi } from "vitest";
import {
  PlatformApiClient,
  createGoalOperation,
  updateGoalOperation,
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

const NOTE = "A plain refusal that names the closest workaround passes.";
const SOURCES = [
  { url: "https://docs.example.com/notes", title: "Notes" },
  { url: "https://docs.example.com/records" },
];

/** A client that answers every goal write with `{ id }` and records bodies. */
function clientWithBodies() {
  const bodies: Array<Record<string, unknown>> = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/projects")) {
      return Response.json({ items: [PROJECT] });
    }
    bodies.push(JSON.parse(String(init?.body ?? "{}")));
    return Response.json({ id: "goal-1", projectId: PROJECT.id });
  });
  const client = new PlatformApiClient({
    baseUrl: "https://api.test/api/v1",
    getAuth: () => "t",
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { client, bodies };
}

const CONTEXT = { signal: new AbortController().signal };
const CREATE = {
  goal: "Delete the note named Q3",
  persona: "persona-1",
  environmentIds: ["env-1"],
  iterations: 1,
  maxTurns: 6,
};

describe("goal lineage on create_goal and update_goal", () => {
  it("create_goal sends the three fields", async () => {
    const { client, bodies } = clientWithBodies();
    const input = createGoalOperation.inputSchema.parse({
      ...CREATE,
      judgeNote: ` ${NOTE} `,
      sources: SOURCES,
      possibleGap: true,
    });
    await createGoalOperation.execute(input, { client, ...CONTEXT });
    expect(bodies[0]).toMatchObject({
      judgeNote: NOTE,
      sources: SOURCES,
      possibleGap: true,
    });
  });

  it("create_goal sends no lineage key the caller left out", async () => {
    const { client, bodies } = clientWithBodies();
    await createGoalOperation.execute(
      createGoalOperation.inputSchema.parse(CREATE),
      { client, ...CONTEXT }
    );
    expect(bodies[0]).not.toHaveProperty("judgeNote");
    expect(bodies[0]).not.toHaveProperty("sources");
    expect(bodies[0]).not.toHaveProperty("possibleGap");
  });

  it("update_goal forwards null to clear and a value to set", async () => {
    const { client, bodies } = clientWithBodies();
    const input = updateGoalOperation.inputSchema.parse({
      goalId: "goal-1",
      judgeNote: null,
      sources: SOURCES,
      possibleGap: null,
    });
    await updateGoalOperation.execute(input, { client, ...CONTEXT });
    expect(bodies[0]).toEqual({
      judgeNote: null,
      sources: SOURCES,
      possibleGap: null,
    });
  });

  it.each([
    ["a 2,001-character note", { judgeNote: "x".repeat(2001) }],
    ["a non-http source", { sources: [{ url: "ftp://docs.example.com" }] }],
    [
      "11 sources",
      {
        sources: Array.from({ length: 11 }, (_, i) => ({
          url: `https://docs.example.com/${i}`,
        })),
      },
    ],
    [
      "a title over 200 characters",
      { sources: [{ url: "https://a.example", title: "t".repeat(201) }] },
    ],
  ])("refuses %s in the input schema", (_label, extra) => {
    expect(
      createGoalOperation.inputSchema.safeParse({ ...CREATE, ...extra }).success
    ).toBe(false);
    expect(
      updateGoalOperation.inputSchema.safeParse({ goalId: "g", ...extra })
        .success
    ).toBe(false);
  });
});

import { beforeEach, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";

const authFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session-token", () => ({ authFetch }));

import { cancelEvalRun } from "../eval-cancel-api";
import {
  fetchEvalDescriptionExperiment,
  listEvalDescriptionExperimentsForRun,
  proposeEvalDescriptionRewrite,
  startEvalDescriptionExperiment,
} from "../eval-description-experiment-api";
import { evalReadFetch } from "../eval-read-client";
import { fetchEvalRunRouteFacts } from "../eval-route-facts-api";
import { fetchEvalRunCompare } from "../eval-run-compare-api";
import { fetchEvalRunDecisionSummary } from "../eval-run-decision-summary-api";
import { fetchEvalRunIterationChains } from "../eval-run-iterations-api";
import { fetchEvalRunServerFacts } from "../eval-server-facts-api";
import { fetchEvalRunStageAnalytics } from "../eval-stage-analytics-api";

beforeEach(() => authFetch.mockReset());

it("leaves the sign-in to authFetch and passes the rest through", async () => {
  await checkProperty(
    async (draw) => {
      const named = draw.pick(["authorization", "Authorization"]);
      const other: Record<string, string> =
        draw.choice(1) === 0 ? {} : { "x-request-id": "r-1" };
      const headers = draw.pick([
        { ...other, [named]: "Bearer " },
        new Headers({ ...other, [named]: "Bearer " }),
        other,
        undefined,
      ]);
      await evalReadFetch("/api/v1/x", { method: "POST", headers });
      const [url, init] = authFetch.mock.lastCall!;
      expect([url, init.method]).toEqual(["/api/v1/x", "POST"]);
      expect([...init.headers]).toEqual(headers ? Object.entries(other) : []);
    },
    { everyCase: true, maxCases: 100 },
  );
});

const run = { projectId: "p", runId: "r" };
const experiment = { projectId: "p", experimentId: "e" };
const readers = {
  cancel: () => cancelEvalRun(run),
  compare: () => fetchEvalRunCompare(run),
  "route facts": () => fetchEvalRunRouteFacts(run),
  "server facts": () => fetchEvalRunServerFacts(run),
  iterations: () => fetchEvalRunIterationChains(run),
  "stage analytics": () => fetchEvalRunStageAnalytics(run),
  "decision summary": () => fetchEvalRunDecisionSummary(run),
  "propose rewrite": () =>
    proposeEvalDescriptionRewrite({ ...run, toolName: "t" }),
  "start experiment": () => startEvalDescriptionExperiment(experiment),
  "one experiment": () => fetchEvalDescriptionExperiment(experiment),
  "experiments of a run": () => listEvalDescriptionExperimentsForRun(run),
};

type Refusal = readonly [status: number, code?: string];
const refusals: Record<string, readonly Refusal[]> = {
  "missing run": [[404, "NOT_FOUND"]],
  // A server that never shipped the route sends no code with its 404.
  "missing route": [
    [404],
    [405],
    [501],
    [404, "FEATURE_NOT_SUPPORTED"],
    [501, "NOT_IMPLEMENTED"],
  ],
  "other error": [
    [400, "VALIDATION_ERROR"],
    [403, "FORBIDDEN"],
    [500, "INTERNAL_ERROR"],
    [401],
    [429],
    [503],
  ],
};

async function kindSaid(read: () => Promise<unknown>, [status, code]: Refusal) {
  const body = code ? JSON.stringify({ code, message: "No." }) : "No.";
  authFetch.mockImplementation(async () => new Response(body, { status }));
  return read().then(
    () => "an answer",
    (error) => error.kind,
  );
}

it("tells a missing route from a missing run, in every reader", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const [name, read] = draw.pick(Object.entries(readers));
      const [meaning, ways] = draw.pick(Object.entries(refusals));
      const refusal = draw.pick(ways);
      // The known failure below.
      if (name === "decision summary" && `${refusal}` === "404") draw.skip();
      const said = await kindSaid(read, refusal);
      draw.note(`${name}: ${meaning} (${refusal.join(" ")}) read as "${said}"`);
      draw.saw(meaning);
      if ((said === "notFound") !== (meaning === "missing run"))
        return "only a missing run reads as not found";
      if ((said === "routeUnavailable") !== (meaning === "missing route"))
        return "only a missing route reads as not supported";
    },
    { everyCase: true, maxCases: 200 },
  );
  expect(saw).toEqual({
    "missing run": 11,
    "missing route": 54,
    "other error": 66,
  });
});

// PP-447: a server that never shipped the route looks like a run that is gone.
it.fails(
  "reads a 404 without a code as a missing decision summary route",
  async () => {
    expect(await kindSaid(readers["decision summary"], [404])).toBe(
      "routeUnavailable",
    );
  },
);

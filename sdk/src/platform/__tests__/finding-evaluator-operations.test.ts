import { expect, it } from "vitest";
import { PlatformApiClient } from "../client.js";
import { getFindingResolutionOperation as read, proposeFindingEvaluatorOperation as propose } from "../finding-evaluator-operations.js";
import { evalBacktestDraftSchema } from "../../contract/eval-backtest.js";

it("returns a backtest draft without saving a check", async () => {
  const scope = {
    suiteId: "suite",
    runId: "run",
    findingId: "finding",
    decidedAt: 100,
    toolName: "lookup",
  };
  const draft = {
    assertions: {
      mode: "extend",
      list: [{ type: "noRepeatedIdenticalCall", role: "advisory", toolName: "lookup" }],
    },
  };
  const client = new PlatformApiClient({
    baseUrl: "https://example.test/api/v1",
    getAuth: () => "test-key",
    fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/projects")) {
        return Response.json({ items: [{ id: "p1", name: "Project", organizationId: "org" }] });
      }
      expect(path).toBe("/api/v1/projects/p1/review-findings/evaluator-draft");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual(scope);
      return Response.json(draft);
    },
  });
  expect(propose.readOnly).toBe(true);
  const result = await propose.execute({ project: "p1", ...scope }, { client });
  expect(evalBacktestDraftSchema.parse(result.draft)).toEqual(draft);
});

it("reads only a specific acceptance and returns the supporting run", async () => {
  const summary = { evaluator: { id: "duplicate", version: 1 }, state: "reopened", supportingRunId: "later" };
  const client = new PlatformApiClient({
    baseUrl: "https://example.test/api/v1",
    getAuth: () => "test-key",
    fetch: async (url) => {
      const { pathname, searchParams } = new URL(String(url));
      if (pathname.endsWith("/projects")) {
        return Response.json({ items: [{ id: "p1", name: "Project", organizationId: "org" }] });
      }
      expect(pathname).toBe("/api/v1/projects/p1/review-findings/resolution");
      expect(Object.fromEntries(searchParams)).toEqual({suiteId:"suite", runId:"run", findingId:"finding", decidedAt:"100"});
      return Response.json(summary);
    },
  });
  expect(await read.execute({project:"p1",suiteId:"suite", runId:"run", findingId:"finding", decidedAt:100},{client})).toEqual(summary);
});

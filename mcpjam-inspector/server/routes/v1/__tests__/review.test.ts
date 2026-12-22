/**
 * The session review routes. Convex is mocked at `convex/browser`, so
 * these prove the gateway: what it forwards, what it adds (the channel an
 * agent's writes came through), what it refuses before the backend is called,
 * and how a backend refusal is answered. The backend's rules are covered there.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";

const mocks = vi.hoisted(() => ({
  guest: vi.fn(),
  query: vi.fn(),
  mutation: vi.fn(),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: mocks.guest,
}));
vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return { setAuth: vi.fn(), query: mocks.query, mutation: mocks.mutation };
  }),
}));

import v1Routes from "../index.js";

const PROJECT = "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const OTHER = "p2xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const BASE = `/api/v1/projects/${PROJECT}`;

type Handler = (args: Record<string, any>) => unknown;
let queries: Record<string, Handler>;
let mutations: Record<string, Handler>;

const nameOf = (value: unknown) => getFunctionName(value as never);
const calls = (mock: typeof mocks.mutation, name: string) =>
  mock.mock.calls.filter(([fn]) => nameOf(fn) === name).map(([, args]) => args);

function request(method: string, path: string, body?: unknown) {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return app.request(`https://inspector.test${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer tok",
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}
const json = async (response: Response | Promise<Response>) =>
  (await (await response).json()) as Record<string, any>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVEX_URL", "https://convex.example.com");
  vi.stubEnv("CONVEX_HTTP_URL", "https://convex-http.example.com");
  mocks.guest.mockResolvedValue({ valid: false });
  queries = {};
  mutations = {};
  mocks.query.mockImplementation(async (fn, args) => {
    const handler = queries[nameOf(fn)];
    if (!handler) throw new Error(`unexpected query ${nameOf(fn)}`);
    return handler(args);
  });
  mocks.mutation.mockImplementation(async (fn, args) => {
    const handler = mutations[nameOf(fn)];
    if (!handler) throw new Error(`unexpected mutation ${nameOf(fn)}`);
    return handler(args);
  });
});

describe("review routes", () => {
  it("reads the allowance without accepting a supplied identity", async () => {
    const path = `${BASE}/eval-approval-status?planHash=plan&allowanceId=a`;
    queries["evalRunStarts:approvalStatus"] = () => ({ status: "expired" });
    expect(await json(request("GET", path))).toEqual({ status: "expired" });
    expect((await request("GET", path + "&userId=other")).status).toBe(400);
    expect(calls(mocks.query, "evalRunStarts:approvalStatus")).toEqual([
      { projectId: PROJECT, planHash: "plan", allowanceId: "a" },
    ]);
  });

  it("binds evidence and a saved acceptance to the route project and run", async () => {
    const path = `${BASE}/eval-runs/run1/review-`;
    const scope = { projectId: PROJECT, suiteId: "suite", runId: "run1" };
    mutations["reviewQueue:searchEvidence"] = () => ({ current: [], previous: [] });
    mutations["reviewQueue:decisionStatus"] = () => ({ status: "stale", nextAction: "refresh_review" });
    expect((await request("GET", path + "evidence?suiteId=suite&sessionId=s")).status).toBe(200);
    expect(calls(mocks.mutation, "reviewQueue:searchEvidence")).toEqual([{ ...scope, sessionId: "s" }]);
    const url = path + "status?suiteId=suite&findingId=f&decidedAt=";
    expect(await json(request("GET", url + "123"))).toEqual({ status: "stale", nextAction: "refresh_review" });
    for (const value of ["", "12.5", "0", "123&projectId=other"]) {
      expect((await request("GET", url + value)).status).toBe(400);
    }
    expect(calls(mocks.mutation, "reviewQueue:decisionStatus")).toEqual([{ ...scope, findingId: "f", decidedAt: 123 }]);
  });

  it("reads the review queue of a run", async () => {
    const queue = { total: 2, items: [{ sessionId: "s1" }] };
    queries["reviewQueue:getForRun"] = () => queue;
    const response = await request(
      "GET",
      `${BASE}/eval-runs/run1/review-queue`,
    );
    expect(await json(response)).toEqual(queue);
    expect(calls(mocks.query, "reviewQueue:getForRun")).toEqual([
      { runId: "run1", projectId: PROJECT },
    ]);
  });

  it("requires the exact acceptance to read a resolution", async () => {
    const fn = "reviewFindings:getFindingResolution";
    const url = BASE + "/review-findings/resolution?suiteId=s&runId=r&findingId=f";
    const summary = { evaluator: { id: "duplicate", version: 1 }, state: "reopened", supportingRunId: "later" };
    mutations[fn] = () => summary;
    expect((await request("GET", url)).status).toBe(400);
    expect(await json(await request("GET", url + "&decidedAt=100"))).toEqual(summary);
    expect(calls(mocks.mutation, fn)).toEqual([
      { suiteId: "s", findingId: "f", projectId: PROJECT, sourceRunId: "r", acceptedAt: 100 },
    ]);
  });

  it("keeps the requested advisory run separate from the source", async () => {
    const fn = "reviewFindings:getFindingResolution";
    const url = BASE + "/review-findings/resolution?suiteId=s&runId=r&findingId=f&decidedAt=100";
    const advisory = { runId: "later", iterations: [{ iterationId: "i", passed: false }] };
    const summary = { evaluator: { id: "duplicate", version: 1 }, state: "open", supportingRunId: null, advisory };
    mutations[fn] = () => summary;
    expect((await request("GET", url + "&outcomeRunId=")).status).toBe(400);
    const response = await request("GET", url + "&outcomeRunId=later");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await json(response)).toEqual(summary);
    expect(calls(mocks.mutation, fn)).toEqual([
      { suiteId: "s", findingId: "f", projectId: PROJECT, sourceRunId: "r", acceptedAt: 100, outcomeRunId: "later" },
    ]);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("maps the exact Review acceptance to a read-only draft", async () => {
    const fn = "reviewFindings:proposeHostedFindingEvaluator";
    const url = BASE + "/review-findings/evaluator-draft";
    const scope = { suiteId: "suite", findingId: "finding", toolName: "lookup" };
    const body = { ...scope, runId: "run", decidedAt: 100 };
    const draft = { assertions: { mode: "extend", list: [] } };
    mutations[fn] = () => draft;
    expect((await request("POST", url, { ...body, projectId: OTHER })).status).toBe(400);
    expect((await request("POST", url, scope)).status).toBe(400);
    expect((await request("POST", url, body)).status).toBe(200);
    expect(calls(mocks.mutation, fn)).toEqual([
      { ...scope, projectId: PROJECT, sourceRunId: "run", acceptedAt: 100 },
    ]);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("lists notes by session or by run, and only this project's", async () => {
    queries["sessionNotes:listForSession"] = () => [
      { _id: "n1", _creationTime: 1, projectId: PROJECT, body: "a" },
      { _id: "n2", _creationTime: 1, projectId: OTHER, body: "b" },
    ];
    queries["sessionNotes:listForRun"] = () => [];
    const bySession = await json(
      request("GET", `${BASE}/session-notes?session=s1`),
    );
    expect(bySession.notes).toEqual([
      { id: "n1", projectId: PROJECT, body: "a" },
    ]);
    await request("GET", `${BASE}/session-notes?run=run1`);
    expect(calls(mocks.query, "sessionNotes:listForRun")).toEqual([
      { runKind: "eval", runId: "run1", projectId: PROJECT },
    ]);
    expect((await request("GET", `${BASE}/session-notes`)).status).toBe(400);
    expect(
      (await request("GET", `${BASE}/session-notes?session=a&run=b`)).status,
    ).toBe(400);
  });

  it("adds a note marked with the channel it came through", async () => {
    mutations["sessionNotes:add"] = () => "note1";
    const body = {
      sessionId: "s1",
      anchor: { kind: "tool", toolName: "search" },
      body: "Repeats the query.",
    };
    const response = await request("POST", `${BASE}/session-notes`, body);
    expect(response.status).toBe(201);
    expect(await json(response)).toEqual({ id: "note1" });
    expect(calls(mocks.mutation, "sessionNotes:add")).toEqual([
      { ...body, viaClient: "rest", projectId: PROJECT },
    ]);
  });

  it("edits and removes a note as the channel it came through, and passes on a refusal", async () => {
    mutations["sessionNotes:update"] = () => null;
    mutations["sessionNotes:remove"] = () => null;
    const edited = await request("PATCH", `${BASE}/session-notes/note1`, {
      body: "Repeats the same query.",
    });
    expect(edited.status).toBe(200);
    expect(await json(edited)).toEqual({ id: "note1", updated: true });
    expect(calls(mocks.mutation, "sessionNotes:update")).toEqual([
      {
        noteId: "note1",
        body: "Repeats the same query.",
        viaClient: "rest",
        projectId: PROJECT,
      },
    ]);
    const removed = await request("DELETE", `${BASE}/session-notes/note1`);
    expect(await json(removed)).toEqual({ id: "note1", removed: true });
    expect(calls(mocks.mutation, "sessionNotes:remove")).toEqual([
      { noteId: "note1", viaClient: "rest", projectId: PROJECT },
    ]);

    const refusal =
      "This note was written in the app, so it can be removed only there. Add a note that corrects it instead.";
    mutations["sessionNotes:remove"] = () => {
      throw new ConvexError(refusal);
    };
    const refused = await request("DELETE", `${BASE}/session-notes/note2`);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(await json(refused))).toContain("written in the app");
    expect(
      (
        await request("PATCH", `${BASE}/session-notes/note1`, {
          body: "x".repeat(2001),
        })
      ).status,
    ).toBe(400);
  });

  it("refuses a note with an unknown anchor or too long a body before calling the backend", async () => {
    const bad = [
      { sessionId: "s1", anchor: { kind: "line" }, body: "x" },
      { sessionId: "s1", anchor: { kind: "session" }, body: "x".repeat(2001) },
    ];
    for (const body of bad)
      expect(
        (await request("POST", `${BASE}/session-notes`, body)).status,
      ).toBe(400);
    expect(mocks.mutation).not.toHaveBeenCalled();
  });

  it("proposes findings for the run as the channel they came through", async () => {
    mutations["reviewFindings:propose"] = () => ["f1"];
    const findings = [{ title: "Search ignores filters", sessionIds: ["s1"] }];
    const response = await request(
      "POST",
      `${BASE}/eval-runs/run1/review-findings`,
      { findings },
    );
    expect(response.status).toBe(201);
    expect(await json(response)).toEqual({ findingIds: ["f1"] });
    expect(calls(mocks.mutation, "reviewFindings:propose")).toEqual([
      {
        runKind: "eval",
        runId: "run1",
        findings,
        viaClient: "rest",
        projectId: PROJECT,
      },
    ]);
    expect(
      (
        await request("POST", `${BASE}/eval-runs/run1/review-findings`, {
          findings: [],
        })
      ).status,
    ).toBe(400);
  });

  it("lists a run's findings and suggestions, or the project's accepted findings", async () => {
    queries["reviewFindings:listForRun"] = () => ({
      suggestions: [{ id: "sg1", title: "t" }],
      findings: [
        { _id: "f1", _creationTime: 1, projectId: PROJECT, title: "x" },
      ],
    });
    queries["reviewFindings:listAcceptedForProject"] = () => [
      { _id: "f2", _creationTime: 1, title: "y", fixIn: "server" },
    ];
    expect(
      await json(request("GET", `${BASE}/review-findings?run=run1`)),
    ).toEqual({
      suggestions: [{ id: "sg1", title: "t" }],
      findings: [{ id: "f1", projectId: PROJECT, title: "x" }],
    });
    expect(
      await json(request("GET", `${BASE}/review-findings?status=accepted`)),
    ).toEqual({
      findings: [{ id: "f2", title: "y", fixIn: "server" }],
    });
    expect(calls(mocks.query, "reviewFindings:listAcceptedForProject")).toEqual(
      [{ projectId: PROJECT }],
    );
    expect((await request("GET", `${BASE}/review-findings`)).status).toBe(400);
  });

  it("answers a turned-off flag with 403 and the backend's message", async () => {
    queries["reviewQueue:getForRun"] = () => {
      throw new ConvexError({
        code: "SESSION_REVIEW_FLAG_OFF",
        message: "Session review is off for this account.",
      });
    };
    const response = await request(
      "GET",
      `${BASE}/eval-runs/run1/review-queue`,
    );
    expect(response.status).toBe(403);
    expect(JSON.stringify(await json(response))).toContain(
      "Session review is off for this account.",
    );
  });
});

it("explains changed targets without creating another Experiment", async () => {
  mutations["evalRunStarts:requestBenchmarkApproval"] = () => {
    throw new ConvexError({ code: "EVAL_PAIR_NEW_EXPERIMENT", message: "internal" });
  };
  const response = await request("POST", `${BASE}/benchmark-approvals`, {
    suiteId: "suite", repetitions: 1, planHash: "a".repeat(64), inputHash: "b".repeat(64),
  });
  expect(response.status).toBe(409);
  expect(await json(response)).toEqual({
    code: "CONFLICT",
    message: "Start a new Experiment on the original Benchmark to use different targets. The same spending limit applies.",
    details: { code: "EVAL_PAIR_NEW_EXPERIMENT" },
  });
  expect(mocks.mutation).toHaveBeenCalledTimes(1);
});

it("lets an agent request but never decide a Benchmark allowance", async () => {
  const path = `${BASE}/benchmark-approvals`;
  const planHash = "a".repeat(64);
  const inputHash = "b".repeat(64);
  const selection = { suiteId: "suite", repetitions: 1 };
  const body = { ...selection, planHash, inputHash };
  const ref = { projectId: PROJECT, requestId: "request" };
  mutations["evalRunStarts:requestBenchmarkApproval"] = () => ref;
  expect(await json(request("POST", path, body))).toEqual(ref);
  expect((await request("POST", path, { ...body, approve: true })).status).toBe(400);
  expect(calls(mocks.mutation, "evalRunStarts:requestBenchmarkApproval")).toEqual([
    { request: { ...selection, projectId: PROJECT }, planHash, inputHash },
  ]);
  mutations["evalRunStarts:resumeBenchmarkApproval"] = () => ({
    ...ref, status: "declined", selection, allowanceId: "hidden", cells: ["not exposed"],
  });
  expect(await json(request("GET", path + "/request"))).toEqual({ ...ref, status: "declined" });
});

it("forwards an original ceiling separately from the plan and reads its balance", async () => {
  const path = `${BASE}/benchmark-approvals`;
  const ref = { projectId: PROJECT, requestId: "request" };
  const selection = { suiteId: "suite", repetitions: 1 };
  const hashes = { planHash: "a".repeat(64), inputHash: "b".repeat(64) };
  const body = { ...selection, ...hashes, limitMicros: 0 };
  mutations["evalRunStarts:requestBenchmarkApproval"] = () => ref;
  for (const invalid of [{ verificationOf: "original" }, { limitMicros: -1 }, { limitMicros: 0.5 }, { limitMicros: Number.MAX_SAFE_INTEGER + 1 }]) {
    expect((await request("POST", path, { ...body, ...invalid })).status).toBe(400);
  }
  expect(await json(request("POST", path, body))).toEqual(ref);
  expect(calls(mocks.mutation, "evalRunStarts:requestBenchmarkApproval")).toEqual([
    { request: { ...selection, projectId: PROJECT }, ...hashes, limitMicros: 0 },
  ]);
  const status = { ...ref, selection: { ...selection, caseIds: ["b","a"], environmentIds: ["e2","e1"], repetitions: 3 },
    pins: [{ testCaseId: "b", evalScenarioRevisionId: "r" }, { testCaseId: "a" }],
    status: "pending", limitMicros: 3000000, remainingMicros: 2500000, requiredMicros: 2000000 };
  mutations["evalRunStarts:resumeBenchmarkApproval"] = () => ({ ...status, allowanceId: "hidden" });
  expect(await json(request("GET", path + "/request"))).toEqual(status);
});

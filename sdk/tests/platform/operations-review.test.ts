import {
  requestBenchmarkApprovalOperation,
  getBenchmarkApprovalOperation,
} from "../../src/platform/benchmark-approval-operations.js";
import { describe, expect, it, vi } from "vitest";
import { derivePermalinksFor } from "../../src/platform/permalinks.js";
import {
  getReviewStatusOperation,
  getApprovalStatusOperation,
  getExperimentDecisionOperation,
  proposeReviewEvidenceOperation,
  searchReviewEvidenceOperation,
} from "../../src/platform/review-resume-operations.js";
import {
  OPERATION_FEATURES,
  PlatformApiClient,
  addSessionNoteOperation,
  removeSessionNoteOperation,
  updateSessionNoteOperation,
  getReviewQueueOperation,
  listReviewFindingsOperation,
  listSessionNotesOperation,
  proposeFindingsOperation,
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
const BASE = "/api/v1/projects/project-1";
type Routes = Record<string, unknown | ((body: unknown) => unknown)>;

/** A client whose API answers from `routes`, recording every request as `METHOD path` with its body. */
function clientWith(routes: Routes) {
  const requests: Array<{ key: string; body?: unknown }> = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ key: key + url.search, body });
    if (key === "GET /api/v1/projects")
      return Response.json({ items: [PROJECT] });
    if (key in routes) {
      const answer = routes[key];
      return Response.json(
        typeof answer === "function"
          ? (answer as (b: unknown) => unknown)(body)
          : answer
      );
    }
    throw new Error(`unexpected ${key}`);
  });
  const client = new PlatformApiClient({
    baseUrl: "https://api.test/api/v1",
    getAuth: () => "t",
    fetch: fetchMock as unknown as typeof fetch,
  });
  const bodyOf = (key: string) => requests.find((r) => r.key === key)?.body;
  return { client, requests, bodyOf };
}
const signal = new AbortController().signal;
const run = <I, O>(
  op: { execute(i: I, c: never): Promise<O> },
  input: I,
  client: PlatformApiClient
) => op.execute(input, { client, signal } as never);
const fail = async (promise: Promise<unknown>) =>
  String(((await promise.catch((e: unknown) => e)) as Error).message);

describe("review operations", () => {
  it.each([
    ["running", "wait"],
    ["failed", "stop"],
    ["settled", "inspect_control"],
  ])(
    "resumes a %s control without asking for Keep or Revert",
    async (status, nextAction) => {
      const input = {
        project: PROJECT.id,
        suiteId: "suite",
        climbId: "c",
        runId: "control",
      };
      const { client, requests } = clientWith({
        [`GET ${BASE}/climbs/c`]: {
          climb: { id: "c", projectId: PROJECT.id, suiteId: "suite" },
          rounds: [{ runId: "control", kind: "baseline", status }],
        },
      });
      expect(
        await run(getExperimentDecisionOperation, input, client)
      ).toMatchObject({ status, nextAction });
      expect(requests.every(({ key }) => key.startsWith("GET "))).toBe(true);
    }
  );

  it.each([
    {
      assessment: "regression",
      control: { delta: { passRate: 0 }, goal: { delta: -0.25 } },
      verdict: "kept",
      decidedBy: "member",
      nextAction: "check_verification_eligibility",
    },
    {
      assessment: "insufficient_evidence",
      control: { reasons: ["missing_goal_grade"], next: "repair_evidence" },
      verdict: "not_decided",
      decidedBy: undefined,
      nextAction: "await_member_decision",
    },
    {
      assessment: "descriptive",
      control: {},
      verdict: "kept",
      decidedBy: "rule",
      nextAction: "await_member_decision",
    },
  ])(
    "keeps $assessment separate from the recorded verdict",
    async ({ assessment, control, verdict, decidedBy, nextAction }) => {
      const input = {
        project: PROJECT.id,
        suiteId: "suite",
        climbId: "c",
        runId: "change",
      };
      const { client } = clientWith({
        [`GET ${BASE}/climbs/c`]: {
          climb: { id: "c", projectId: PROJECT.id, suiteId: "suite" },
          rounds: [
            { runId: "other", measurement: { assessment: "descriptive" } },
            {
              runId: "change",
              kind: "change",
              status: "settled",
              decidedBy,
              verdict,
              measurement: {
                assessment,
                control,
                parent: { assessment: "descriptive" },
              },
            },
          ],
        },
      });
      const result = await run(getExperimentDecisionOperation, input, client);
      expect(result).toMatchObject({ verdict, decidedBy, nextAction });
      expect(result).toHaveProperty("measurement", { assessment });
    }
  );

  it("opens Review from session evidence before a finding exists", async () => {
    const input = {
      project: PROJECT.id,
      suiteId: "suite",
      runId: "run",
      sessionId: "s",
    };
    const { client } = clientWith({
      [`GET ${BASE}/eval-runs/run/review-evidence`]: {
        projectId: PROJECT.id,
        suiteId: "suite",
        runId: "run",
        current: [],
        previous: [],
      },
    });
    const result = await run(searchReviewEvidenceOperation, input, client);
    const [link] = derivePermalinksFor(
      searchReviewEvidenceOperation,
      result,
      input,
      {
        appOrigin: "https://app.mcpjam.com",
      }
    );
    expect(link?.path).toBe(
      `/evaluate/suite/suite/runs/run?view=review&previewTab=benchmarks&benchmark=suite&project=${PROJECT.id}`
    );
  });

  it("reopens only the named direct-objective round and distinguishes a rule from a member", async () => {
    const input = {
      project: PROJECT.id,
      suiteId: "suite",
      climbId: "c",
      runId: "change",
    };
    for (const [decidedBy, verdict, nextAction] of [
      [undefined, "not_decided", "await_member_decision"],
      ["rule", "kept", "await_member_decision"],
      ["member", "reverted", "stop"],
      ["member", "kept", "check_verification_eligibility"],
    ]) {
      const { client } = clientWith({
        [`GET ${BASE}/climbs/c`]: {
          climb: { id: "c", projectId: PROJECT.id, suiteId: "suite" },
          rounds: [
            { runId: "other", status: "running" },
            {
              runId: "change",
              kind: "change",
              status: "settled",
              decidedBy,
              verdict,
              decisionReason: "private",
            },
          ],
        },
      });
      const result = await run(getExperimentDecisionOperation, input, client);
      expect(result).toMatchObject({ nextAction, verdict, decidedBy });
      expect(result).not.toHaveProperty("decisionReason");
      expect(result).not.toHaveProperty("measurement");
      expect(
        await run(
          getExperimentDecisionOperation,
          { ...input, runId: "missing" },
          client
        )
      ).toEqual({ status: "stale", nextAction: "refresh_experiment" });
    }
  });

  it.each(["active", "expired", "exhausted", "revoked"])(
    "reloads %s approval without spending",
    async (status) => {
      const ref = {
        project: PROJECT.id,
        planHash: "plan",
        allowanceId: "approval",
      };
      const key = `GET ${BASE}/eval-approval-status`;
      const { client, requests } = clientWith({ [key]: { status } });
      expect(
        getApprovalStatusOperation.inputSchema.safeParse({
          ...ref,
          userId: "other",
        }).success
      ).toBe(false);
      expect(await run(getApprovalStatusOperation, ref, client)).toEqual({
        status,
      });
      expect(requests.at(-1)?.key).toBe(
        `${key}?planHash=plan&allowanceId=approval`
      );
    }
  );
  it("resumes from a stored acceptance in a new client without reading notes", async () => {
    const path = `${BASE}/eval-runs/run/review-`;
    const scope = { project: PROJECT.id, suiteId: "suite", runId: "run" };
    const proposal = { ...scope, title: "Repeated lookup", sessionIds: ["s"] };
    const { client, bodyOf } = clientWith({
      [`GET ${path}evidence`]: { result: "passed", current: [], previous: [] },
      [`POST ${path}findings`]: { findingIds: ["f"] },
    });
    await run(
      searchReviewEvidenceOperation,
      { ...scope, sessionId: "s" },
      client
    );
    expect(
      proposeReviewEvidenceOperation.inputSchema.safeParse({
        ...proposal,
        noteIds: ["n"],
      }).success
    ).toBe(false);
    const saved = await run(proposeReviewEvidenceOperation, proposal, client);
    expect(bodyOf(`POST ${path}findings`)).toEqual({
      suiteId: "suite",
      findings: [{ title: proposal.title, sessionIds: ["s"] }],
    });
    const restarted = clientWith({
      [`GET ${path}status`]: { status: "stale", nextAction: "refresh_review" },
    });
    const result = await run(
      getReviewStatusOperation,
      { ...scope, findingId: saved.findingId, decidedAt: 123 },
      restarted.client
    );
    expect(restarted.requests.at(-1)?.key).toBe(
      `GET ${path}status?suiteId=suite&findingId=f&decidedAt=123`
    );
    expect(result).toEqual({ status: "stale", nextAction: "refresh_review" });
  });

  it("get_review_queue reads the run's queue and says first how many sessions came back", async () => {
    const queue = {
      total: 120,
      items: [{ sessionId: "s1" }, { sessionId: "s2" }],
    };
    const { client, requests } = clientWith({
      [`GET ${BASE}/eval-runs/run-9/review-queue`]: queue,
    });
    const result = await run(getReviewQueueOperation, { run: "run-9" }, client);
    expect(requests.at(-1)?.key).toBe(
      `GET ${BASE}/eval-runs/run-9/review-queue`
    );
    expect(Object.keys(result)[0]).toBe("summary");
    expect(result.summary).toBe(
      "2 sessions returned of 120 in the run. Each has a digest: the first prompt, its tool calls in order and any error."
    );
    expect(result.items).toEqual(queue.items);
  });

  it("list_session_notes needs exactly one of session and run, and sends the one given", async () => {
    const { client, requests } = clientWith({
      [`GET ${BASE}/session-notes`]: { notes: [] },
    });
    expect(await fail(run(listSessionNotesOperation, {}, client))).toContain(
      "exactly one"
    );
    expect(
      await fail(
        run(listSessionNotesOperation, { session: "a", run: "b" }, client)
      )
    ).toContain("exactly one");
    await run(listSessionNotesOperation, { session: "s1" }, client);
    await run(listSessionNotesOperation, { run: "r1" }, client);
    expect(
      requests
        .map((r) => r.key)
        .filter((key) => !key.endsWith("/projects"))
        .slice(-2)
    ).toEqual([
      `GET ${BASE}/session-notes?session=s1`,
      `GET ${BASE}/session-notes?run=r1`,
    ]);
  });

  it("add_session_note posts the anchor and body, and refuses an empty note", async () => {
    const { client, bodyOf, requests } = clientWith({
      [`POST ${BASE}/session-notes`]: { id: "n1" },
    });
    const anchor = { kind: "tool" as const, toolName: "search" };
    const result = await run(
      addSessionNoteOperation,
      { session: "s1", anchor, body: "Repeats the query." },
      client
    );
    expect(bodyOf(`POST ${BASE}/session-notes`)).toEqual({
      sessionId: "s1",
      kind: "note",
      anchor,
      body: "Repeats the query.",
    });
    expect(result.id).toBe("n1");
    expect(
      await fail(
        run(
          addSessionNoteOperation,
          { session: "s1", anchor, body: " " },
          client
        )
      )
    ).toContain("needs a body");
    await run(
      addSessionNoteOperation,
      {
        session: "s1",
        anchor: { kind: "session" },
        body: "",
        kind: "nothing_to_note",
      },
      client
    );
    expect(requests.at(-1)?.body).toMatchObject({
      kind: "nothing_to_note",
      body: "",
    });
  });

  it("update_session_note and remove_session_note address the note by id", async () => {
    const { client, bodyOf, requests } = clientWith({
      [`PATCH ${BASE}/session-notes/n1`]: { id: "n1", updated: true },
      [`DELETE ${BASE}/session-notes/n1`]: { id: "n1", removed: true },
    });
    const updated = await run(
      updateSessionNoteOperation,
      { note: "n1", body: "Repeats the same query." },
      client
    );
    expect(bodyOf(`PATCH ${BASE}/session-notes/n1`)).toEqual({
      body: "Repeats the same query.",
    });
    expect(updated).toMatchObject({ id: "n1", updated: true });
    const removed = await run(
      removeSessionNoteOperation,
      { note: "n1" },
      client
    );
    expect(requests.at(-1)?.key).toBe(`DELETE ${BASE}/session-notes/n1`);
    expect(removed).toMatchObject({ id: "n1", removed: true });
  });

  it("propose_findings posts the findings to the run", async () => {
    const { client, bodyOf } = clientWith({
      [`POST ${BASE}/eval-runs/r1/review-findings`]: { findingIds: ["f1"] },
    });
    const findings = [{ title: "Search ignores filters", sessionIds: ["s1"] }];
    const result = await run(
      proposeFindingsOperation,
      { run: "r1", findings },
      client
    );
    expect(bodyOf(`POST ${BASE}/eval-runs/r1/review-findings`)).toEqual({
      findings,
    });
    expect(result.findingIds).toEqual(["f1"]);
    expect(
      proposeFindingsOperation.inputSchema.safeParse({
        run: "r1",
        findings: [],
      }).success
    ).toBe(false);
  });

  it("list_review_findings reads a run's findings, or the project's accepted ones", async () => {
    const { client, requests } = clientWith({
      [`GET ${BASE}/review-findings`]: { findings: [] },
    });
    expect(await fail(run(listReviewFindingsOperation, {}, client))).toContain(
      "exactly one"
    );
    await run(listReviewFindingsOperation, { run: "r1" }, client);
    const accepted = await run(
      listReviewFindingsOperation,
      { status: "accepted" },
      client
    );
    expect(accepted.historyCoverage).toBe("bounded");
    expect(
      requests
        .map((r) => r.key)
        .filter((key) => !key.endsWith("/projects"))
        .slice(-2)
    ).toEqual([
      `GET ${BASE}/review-findings?run=r1`,
      `GET ${BASE}/review-findings?status=accepted`,
    ]);
  });

  it("states no decision operation and names no other tool", () => {
    for (const operation of [
      getReviewQueueOperation,
      proposeFindingsOperation,
      addSessionNoteOperation,
      updateSessionNoteOperation,
      removeSessionNoteOperation,
    ]) {
      expect(operation.description).not.toMatch(
        /\b[a-z]+_[a-z_]+\b(?<!nothing_to_note)/
      );
    }
    expect(
      Object.keys(OPERATION_FEATURES).filter(
        (name) =>
          /accept|dismiss/.test(name) &&
          OPERATION_FEATURES[name] === "session-review"
      )
    ).toEqual([]);
  });
});

it("resumes the exact Benchmark request with a new client and stops on decline", async () => {
  const ref = { projectId: PROJECT.id, requestId: "saved" };
  const plan = {
    suiteId: "suite",
    limitMicros: 3000000,
    repetitions: 1,
    planHash: "a".repeat(64),
    inputHash: "b".repeat(64),
  };
  const path = `${BASE}/benchmark-approvals`;
  const first = clientWith({ [`POST ${path}`]: ref });
  const input = { project: PROJECT.id, ...plan };
  expect(
    requestBenchmarkApprovalOperation.inputSchema.safeParse({
      ...input,
      approve: true,
    }).success
  ).toBe(false);
  for (const invalid of [
    { verificationOf: "original" },
    { limitMicros: -1 },
    { limitMicros: 0.1 },
    { limitMicros: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    expect(
      requestBenchmarkApprovalOperation.inputSchema.safeParse({
        ...input,
        ...invalid,
      }).success
    ).toBe(false);
  }
  expect(
    await run(requestBenchmarkApprovalOperation, input, first.client)
  ).toMatchObject(ref);
  expect(first.bodyOf(`POST ${path}`)).toEqual(plan);
  const selection = {
    suiteId: "suite",
    caseIds: ["b", "a"],
    environmentIds: ["env"],
    repetitions: 3,
  };
  const pins = [{ testCaseId: "b" }, { testCaseId: "a" }];
  const saved = { project: PROJECT.id, requestId: "saved" };
  for (const [status, nextAction] of [
    ["pending", "await_member_decision"],
    ["active", "check_plan"],
    ["running", "wait"],
    ["declined", "stop"],
  ]) {
    const resume =
      status === "declined" || status === "running" ? {} : { selection, pins };
    const fresh = clientWith({
      [`GET ${path}/saved`]: {
        ...ref,
        ...resume,
        status,
        allowanceId: status === "active" ? "allowed" : undefined,
      },
    });
    expect(
      await run(getBenchmarkApprovalOperation, saved, fresh.client)
    ).toMatchObject({ ...resume, status, nextAction });
  }
  const missing = clientWith({
    [`GET ${path}/saved`]: { ...ref, status: "active", allowanceId: "allowed" },
  });
  expect(
    await run(getBenchmarkApprovalOperation, saved, missing.client)
  ).toMatchObject({ nextAction: "stop" });
});

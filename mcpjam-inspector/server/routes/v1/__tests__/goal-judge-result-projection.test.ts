/**
 * The goal judge's answer for one eval iteration or goal run session, at the
 * API boundary.
 *
 * Pinned against production code, not a copy of it:
 *   - the projection re-reads the value through the SDK's contract and leaves
 *     out what it can't read, rather than passing an unknown shape through;
 *   - the iterations route and the goal session DTO carry it, and leave it out
 *     when the platform sends none;
 *   - the published schema accepts every answer the contract allows and lists
 *     the same statuses and reasons. `openapi-types-parity` can't check this:
 *     the SDK type is a zod-inferred union, not a `platform/types.ts` interface.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { Hono } from "hono";
import Ajv2020 from "ajv/dist/2020.js";
import {
  GOAL_JUDGE_NOT_APPLICABLE_REASONS,
  GOAL_JUDGE_STAGE_DELIVERIES,
  goalJudgeResultSchema,
  type GoalJudgeResult,
} from "@mcpjam/sdk/contract";

const { validateGuestTokenMock, convexQueryMock } = vi.hoisted(() => ({
  validateGuestTokenMock: vi.fn(),
  convexQueryMock: vi.fn(),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: validateGuestTokenMock,
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return {
      setAuth: vi.fn(),
      query: convexQueryMock,
      mutation: vi.fn(),
      action: vi.fn(),
    };
  }),
}));

import v1Routes from "../index.js";
import { toGoalJudgeResultProjection } from "../goal-judge-result-projection.js";
import { toGoalSessionDto } from "../goals.js";

const VERDICT = {
  score: 0.8,
  passed: true,
  threshold: 0.7,
  model: "judge-model",
  explanation: "The answer names the refund.",
  gradedAt: 1_700_000_000_000,
};

/** Every status, and every reason the contract allows. */
const EXAMPLES: GoalJudgeResult[] = [
  { status: "scored", verdict: VERDICT, stageDelivery: "applied" },
  {
    status: "scored",
    verdict: {
      ...VERDICT,
      threshold: null,
      model: null,
      explanation: null,
      gradedAt: null,
    },
  },
  { status: "error", errorCode: "org_keys_required", stageDelivery: null },
  { status: "running", reason: "regrade" },
  { status: "running", reason: null },
  { status: "queued" },
  { status: "not_requested" },
  { status: "skipped", reason: "case_opted_out" },
  ...GOAL_JUDGE_NOT_APPLICABLE_REASONS.map((reason) => ({
    status: "not_applicable" as const,
    reason,
  })),
];

/** Values a newer or broken platform could send, which this build can't read. */
const UNREADABLE: unknown[] = [
  { status: "paused" },
  { status: "scored" },
  { status: "scored", verdict: { ...VERDICT, score: "0.8" } },
  { status: "error" },
  { status: "not_applicable", reason: "later" },
  { status: "scored", verdict: VERDICT, stageDelivery: "sent" },
];

describe("toGoalJudgeResultProjection", () => {
  it("carries every answer the contract allows, unchanged", () => {
    for (const goalCompletion of EXAMPLES) {
      expect(toGoalJudgeResultProjection({ goalCompletion })).toEqual({
        judges: { goalCompletion },
      });
    }
  });

  it("OMITS the field when the platform sends none", () => {
    for (const judges of [undefined, null, {}, "scored", 1]) {
      expect(toGoalJudgeResultProjection(judges)).toEqual({});
    }
  });

  it("OMITS a value it can't read rather than guessing", () => {
    for (const goalCompletion of UNREADABLE) {
      expect(toGoalJudgeResultProjection({ goalCompletion })).toEqual({});
    }
  });

  it("drops every key outside the contract", () => {
    const projected = toGoalJudgeResultProjection({
      goalCompletion: {
        status: "scored",
        verdict: { ...VERDICT, generationId: "gen_1" },
        goalCompletionJobId: "job_1",
      },
      groundedness: { status: "queued" },
    });
    expect(projected).toEqual({
      judges: { goalCompletion: { status: "scored", verdict: VERDICT } },
    });
  });
});

describe("the goal run session DTO", () => {
  const row = {
    id: "session_doc_1",
    chatSessionId: "chat_1",
    projectId: "p1",
    goalScore: { status: "completed", generationId: "gen_1" },
  };

  it("carries the session's grade beside the stored record", () => {
    const dto = toGoalSessionDto(
      { ...row, judges: { goalCompletion: EXAMPLES[0] } },
      { legacy: false },
    );
    expect(dto.judges).toEqual({ goalCompletion: EXAMPLES[0] });
    expect(dto.goalScore).toEqual(row.goalScore);
  });

  it("OMITS it when the row carries none or one it can't read", () => {
    for (const judges of [
      undefined,
      { goalCompletion: { status: "paused" } },
    ]) {
      const dto = toGoalSessionDto({ ...row, judges }, { legacy: false });
      expect("judges" in dto).toBe(false);
    }
  });
});

describe("GET …/eval-runs/:runId/iterations", () => {
  const RUN_ID = "run1xxxxxxxxxxxxxxxxxxxxxxxxxxxx";

  function iteration(id: string, extra: Record<string, unknown>) {
    return {
      _id: id,
      suiteRunId: RUN_ID,
      testCaseId: "row-1",
      testCaseSnapshot: { title: "Refund" },
      iterationNumber: 1,
      status: "completed",
      result: "passed",
      ...extra,
    };
  }

  beforeEach(() => {
    vi.stubEnv("CONVEX_URL", "https://example.convex.cloud");
    validateGuestTokenMock.mockResolvedValue({ valid: false });
    convexQueryMock.mockImplementation((name: string) => {
      if (name === "testSuites:getTestSuiteRun") {
        return Promise.resolve({ _id: RUN_ID, projectId: "p1" });
      }
      if (name === "testSuites:listTestSuiteRunIterations") {
        return Promise.resolve({
          page: [
            iteration("it-1", { judges: { goalCompletion: EXAMPLES[0] } }),
            iteration("it-2", {}),
            iteration("it-3", { judges: { goalCompletion: { status: "x" } } }),
          ],
          isDone: true,
          continueCursor: "",
        });
      }
      return Promise.resolve(null);
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("returns each iteration's answer, and leaves out one it can't read", async () => {
    const app = new Hono();
    app.route("/api/v1", v1Routes);
    const res = await app.request(
      `/api/v1/projects/p1/eval-runs/${RUN_ID}/iterations`,
      { headers: { Authorization: "Bearer caller-bearer-token" } },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Array<Record<string, unknown>>;
    };
    expect(body.items[0]?.judges).toEqual({ goalCompletion: EXAMPLES[0] });
    expect("judges" in body.items[1]!).toBe(false);
    expect("judges" in body.items[2]!).toBe(false);
  });
});

type SchemaNode = {
  required?: string[];
  properties?: Record<string, SchemaNode>;
  enum?: unknown[];
  $ref?: string;
  discriminator?: { mapping: Record<string, string> };
};

describe("openapi.json describes the same answer", () => {
  const spec = JSON.parse(
    readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../../../docs/reference/openapi.json",
      ),
      "utf8",
    ),
  ) as { components: { schemas: Record<string, SchemaNode> } };
  const schemas = spec.components.schemas;

  // `ajv/dist/2020` is CJS; under Node's ESM interop the class arrives on
  // `.default` in some resolutions and directly in others.
  const Ajv = ((Ajv2020 as unknown as { default?: typeof Ajv2020 }).default ??
    Ajv2020) as typeof Ajv2020;
  const ajv = new Ajv({ strict: false, logger: false });
  for (const [name, schema] of Object.entries(schemas)) {
    ajv.addSchema(schema as object, `#/components/schemas/${name}`);
  }
  const validate = ajv.getSchema("#/components/schemas/JudgeResults")!;

  it("accepts every answer the contract allows", () => {
    for (const goalCompletion of EXAMPLES) {
      expect(validate({ goalCompletion }), JSON.stringify(goalCompletion)).toBe(
        true,
      );
    }
  });

  it("refuses what the contract refuses", () => {
    for (const goalCompletion of UNREADABLE) {
      expect(validate({ goalCompletion }), JSON.stringify(goalCompletion)).toBe(
        false,
      );
    }
  });

  it("lists the contract's statuses, reasons and deliveries", () => {
    const statuses = goalJudgeResultSchema.options.map(
      (option) => option.shape.status.value,
    );
    expect(
      Object.keys(schemas.GoalJudgeResult?.discriminator?.mapping ?? {}).sort(),
    ).toEqual([...statuses].sort());
    expect(schemas.GoalJudgeNotApplicable?.properties?.reason?.enum).toEqual([
      ...GOAL_JUDGE_NOT_APPLICABLE_REASONS,
    ]);
    for (const variant of ["GoalJudgeScored", "GoalJudgeError"]) {
      expect(schemas[variant]?.properties?.stageDelivery?.enum).toEqual([
        ...GOAL_JUDGE_STAGE_DELIVERIES,
        null,
      ]);
    }
  });

  it("is optional on the iteration and the session, so older rows validate", () => {
    for (const name of ["EvalIteration", "GoalRunSession"]) {
      expect(schemas[name]?.properties?.judges?.$ref).toBe(
        "#/components/schemas/JudgeResults",
      );
      expect(schemas[name]?.required).not.toContain("judges");
    }
  });
});

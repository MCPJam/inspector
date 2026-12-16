import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { getFunctionName, type FunctionReference } from "convex/server";

// `failOnToolError` per case: a top-level boolean on every shape a case is
// created through (`POST …/cases`, `POST …/cases/batch`, a `POST /eval-suites`
// `tests[]` item) and on PATCH, stored as `advancedConfig.failOnToolError`,
// and returned on every case read.

const {
  validateGuestTokenMock,
  authorEvalSuiteMock,
  createAuthorizedManagerMock,
  convexQueryMock,
  convexMutationMock,
} = vi.hoisted(() => ({
  validateGuestTokenMock: vi.fn(),
  authorEvalSuiteMock: vi.fn(),
  createAuthorizedManagerMock: vi.fn(),
  convexQueryMock: vi.fn(),
  convexMutationMock: vi.fn(),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: validateGuestTokenMock,
}));

vi.mock("../../shared/evals.js", async () => {
  const actual = await vi.importActual<typeof import("../../shared/evals.js")>(
    "../../shared/evals.js",
  );
  return { ...actual, authorEvalSuite: authorEvalSuiteMock };
});

vi.mock("../../web/auth.js", async () => {
  const actual =
    await vi.importActual<typeof import("../../web/auth.js")>(
      "../../web/auth.js",
    );
  return { ...actual, createAuthorizedManager: createAuthorizedManagerMock };
});

vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return {
      setAuth: vi.fn(),
      query: convexQueryMock,
      mutation: convexMutationMock,
      action: vi.fn(),
    };
  }),
}));

import v1Routes from "../index.js";

function request(
  method: string,
  path: string,
  body?: Record<string, unknown>,
): Promise<Response> {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return Promise.resolve(
    app.request(path, {
      method,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer tok",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

const SUITE_ID = "suite1xxxxxxxxxxxxxxxxxxxxxxxxxx";
const CASE_ID = "case1xxxxxxxxxxxxxxxxxxxxxxxxxxx";
const SUITE_PATH = `/api/v1/projects/p1/eval-suites/${SUITE_ID}`;
const CASE_PATH = `${SUITE_PATH}/cases/${CASE_ID}`;
const MODEL = "anthropic/claude-haiku-4.5";

const SUITE = { _id: SUITE_ID, projectId: "p1", name: "Smoke" };
const STEPS = [{ id: "s1", kind: "prompt", prompt: "What tools?" }];
const CASE_BODY = { title: "Lists tools", steps: STEPS };
const CASE_DOC = {
  _id: CASE_ID,
  testSuiteId: SUITE_ID,
  projectId: "p1",
  caseKey: "ui_abc",
  title: "Lists tools",
  query: "What tools?",
  runs: 1,
  models: [{ model: MODEL, provider: "anthropic" }],
  caseType: "prompt",
};

/** The stored row each read returns; a test sets its `advancedConfig`. */
let storedCase: Record<string, unknown> = CASE_DOC;

function createdItem(): Record<string, any> {
  const call = convexMutationMock.mock.calls.find(
    (c) => c[0] === "testSuites:createTestCases",
  );
  return call?.[1]?.cases?.[0];
}

function patchArgs(): Record<string, any> {
  const call = convexMutationMock.mock.calls.find(
    (c) => c[0] === "testSuites:updateTestCase",
  );
  return call?.[1];
}

/** Read the case back as stored with `advancedConfig`. */
async function readBack(advancedConfig: unknown) {
  storedCase = { ...CASE_DOC, advancedConfig };
  const res = await request("GET", CASE_PATH);
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  storedCase = CASE_DOC;
  process.env.CONVEX_URL = "https://convex.example.com";
  process.env.CONVEX_HTTP_URL = "https://convex-http.example.com";
  validateGuestTokenMock.mockResolvedValue({ valid: false });
  convexQueryMock.mockImplementation(
    async (ref: string | FunctionReference<"query">) => {
      const name = typeof ref === "string" ? ref : getFunctionName(ref);
      if (name === "testSuites:getTestSuite") return activeSuite;
      if (name === "testSuites:getTestCase") return storedCase;
      if (name === "testSuites:listTestCases") return [storedCase];
      return null;
    },
  );
  convexMutationMock.mockImplementation(async (name: string, args?: any) => {
    if (name === "testSuites:createTestCases") {
      return {
        caseUpsert: {
          committed: (args?.cases ?? []).map((item: any, index: number) => ({
            index,
            title: String(item.title ?? ""),
            testCaseId: CASE_ID,
            replayed: false,
          })),
          failed: [],
        },
        duplicatePolicy: { effectivePolicy: "block", coerced: false },
        warnings: [],
      };
    }
    if (name === "testSuites:updateTestCase") return storedCase;
    return null;
  });
  createAuthorizedManagerMock.mockResolvedValue({
    manager: {
      listServers: () => ["s1"],
      disconnectAllServers: vi.fn().mockResolvedValue(undefined),
    },
    oauthServerUrls: {},
    authenticatedUserId: null,
  });
  authorEvalSuiteMock.mockResolvedValue({
    suiteId: SUITE_ID,
    suiteName: "Fresh suite",
    caseUpsert: { committed: [{ name: "Lists tools" }], failed: [] },
  });
});

let activeSuite: typeof SUITE & { defaultAcceptancePolicy?: string } = SUITE;

describe("expected outcome policy", () => {
  beforeEach(() => {
    activeSuite = { ...SUITE, defaultAcceptancePolicy: "expectedOutcome" };
    return () => {
      activeSuite = SUITE;
    };
  });

  it("stores an explicit requirement and reads back ownership, not the fallback", async () => {
    expect((await readBack(undefined)).failOnToolError).toBe(false);
    const res = await request("POST", SUITE_PATH + "/cases", {
      ...CASE_BODY,
      failOnToolError: true,
    });
    expect(res.status).toBe(201);
    expect(createdItem().predicates).toEqual({
      mode: "extend",
      list: [{ type: "noToolErrors", role: "required" }],
    });
  });

  it("rejects malformed checks alongside a tool error setting", async () => {
    const res = await request("PATCH", CASE_PATH, {
      failOnToolError: true,
      checks: { mode: "extend", list: [{ type: "toolCalledAtLeastOnce" }] },
    });
    expect(res.status).toBe(400);
  });

  it("removes only the required whole-case check", async () => {
    const advisory = { type: "noToolErrors", role: "advisory" };
    storedCase = {
      ...CASE_DOC,
      predicates: {
        mode: "replace",
        list: [advisory, { type: "noToolErrors" }],
      },
    };
    const res = await request("PATCH", CASE_PATH, { failOnToolError: false });
    expect(res.status).toBe(200);
    expect(patchArgs().predicates).toEqual({
      mode: "replace",
      list: [advisory],
    });
  });
});

describe("failOnToolError: false saved through each create shape", () => {
  const CREATES = [
    {
      name: "POST …/cases",
      send: () =>
        request("POST", `${SUITE_PATH}/cases`, {
          ...CASE_BODY,
          failOnToolError: false,
        }),
      stored: () => createdItem().advancedConfig,
    },
    {
      name: "POST …/cases/batch",
      send: () =>
        request("POST", `${SUITE_PATH}/cases/batch`, {
          cases: [{ ...CASE_BODY, failOnToolError: false }],
        }),
      stored: () => createdItem().advancedConfig,
    },
    {
      name: "POST /eval-suites tests[]",
      send: () =>
        request("POST", "/api/v1/projects/p1/eval-suites", {
          name: "Fresh suite",
          serverIds: ["s1"],
          model: MODEL,
          tests: [{ ...CASE_BODY, failOnToolError: false }],
        }),
      stored: () =>
        authorEvalSuiteMock.mock.calls[0][0].tests[0].advancedConfig,
    },
  ];

  for (const create of CREATES) {
    it(`${create.name} stores it and reads it back`, async () => {
      const res = await create.send();
      expect(res.status).toBe(201);
      const stored = create.stored();
      expect(stored).toEqual({ failOnToolError: false });
      expect((await readBack(stored)).failOnToolError).toBe(false);
    });
  }

  it("stores nothing for true, and reads true", async () => {
    const res = await request("POST", `${SUITE_PATH}/cases`, {
      ...CASE_BODY,
      failOnToolError: true,
    });
    expect(res.status).toBe(201);
    expect(createdItem()).not.toHaveProperty("advancedConfig");
    expect((await readBack(undefined)).failOnToolError).toBe(true);
  });

  it("a suite item keeps its other advanced settings, and the field wins", async () => {
    const res = await request("POST", "/api/v1/projects/p1/eval-suites", {
      name: "Fresh suite",
      serverIds: ["s1"],
      model: MODEL,
      tests: [
        {
          ...CASE_BODY,
          failOnToolError: true,
          advancedConfig: { system: "Be brief.", failOnToolError: false },
        },
      ],
    });
    expect(res.status).toBe(201);
    expect(
      authorEvalSuiteMock.mock.calls[0][0].tests[0].advancedConfig,
    ).toEqual({ system: "Be brief." });
  });

  it.each([
    [
      "POST …/cases",
      "POST",
      `${SUITE_PATH}/cases`,
      { ...CASE_BODY, failOnToolError: "no" },
    ],
    ["PATCH", "PATCH", CASE_PATH, { failOnToolError: 0 }],
    [
      "POST /eval-suites",
      "POST",
      "/api/v1/projects/p1/eval-suites",
      {
        name: "Fresh suite",
        serverIds: ["s1"],
        model: MODEL,
        tests: [{ ...CASE_BODY, failOnToolError: "false" }],
      },
    ],
  ])("%s refuses a non-boolean", async (_name, method, path, body) => {
    const res = await request(method, path, body);
    expect(res.status).toBe(400);
    expect(convexMutationMock).not.toHaveBeenCalled();
    expect(authorEvalSuiteMock).not.toHaveBeenCalled();
  });
});

describe("failOnToolError on PATCH", () => {
  it("sets false and keeps the case's other advanced settings", async () => {
    storedCase = { ...CASE_DOC, advancedConfig: { system: "Be brief." } };
    const res = await request("PATCH", CASE_PATH, { failOnToolError: false });
    expect(res.status).toBe(200);
    expect(patchArgs().advancedConfig).toEqual({
      system: "Be brief.",
      failOnToolError: false,
    });
  });

  it("restores true by removing the key", async () => {
    storedCase = {
      ...CASE_DOC,
      advancedConfig: { temperature: 0.2, failOnToolError: false },
    };
    const res = await request("PATCH", CASE_PATH, { failOnToolError: true });
    expect(res.status).toBe(200);
    expect(patchArgs().advancedConfig).toEqual({ temperature: 0.2 });
  });

  it("sends {} when restoring true leaves nothing, so the stored false is cleared", async () => {
    storedCase = { ...CASE_DOC, advancedConfig: { failOnToolError: false } };
    const res = await request("PATCH", CASE_PATH, { failOnToolError: true });
    expect(res.status).toBe(200);
    expect(patchArgs().advancedConfig).toEqual({});
  });

  it("leaves advancedConfig alone when the field is not sent", async () => {
    storedCase = { ...CASE_DOC, advancedConfig: { failOnToolError: false } };
    const res = await request("PATCH", CASE_PATH, { title: "Renamed" });
    expect(res.status).toBe(200);
    expect(patchArgs()).not.toHaveProperty("advancedConfig");
  });
});

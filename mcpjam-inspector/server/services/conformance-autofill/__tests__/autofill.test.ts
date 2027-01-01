import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Draft } from "../backend.js";
import type { Catalog, Target } from "../catalog.js";
import { readAutofillEvidence } from "../generation.js";
import { autofillRoutes } from "../../../routes/shared/conformance-autofill.js";
import { WebRouteError } from "../../../routes/web/errors.js";
import runs from "../../../routes/v1/conformance-runs.js";

const { saved, start, authorize, catalogFor } = vi.hoisted(() => ({
  saved: vi.fn(),
  start: vi.fn(),
  authorize: vi.fn(),
  catalogFor: vi.fn(),
}));
vi.mock("../catalog.js", () => ({ withCatalog: catalogFor }));
vi.mock("../../conformance-run-settings.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../conformance-run-settings.js")
  >()),
  readConformanceRunSettings: saved,
}));
vi.mock(
  "../../../routes/shared/conformance-runs.js",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../routes/shared/conformance-runs.js")
    >()),
    startHostedConformanceRun: start,
  }),
);
vi.mock("../../../routes/web/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../routes/web/auth.js")>()),
  authorizeServer: authorize,
}));
vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "signed-in",
}));

const app = new Hono();
app.route("/api/v1", runs);
app.route("/inspector", autofillRoutes(false));
app.route("/local", autofillRoutes(true));
app.onError((error, c) => {
  if (error instanceof WebRouteError)
    return c.json({ message: error.message }, error.status === 409 ? 409 : 400);
  throw error;
});
const target = {
  projectId: "project",
  serverId: "server",
  connectionId: "selected",
};
const settings = { protocol: ["progress-values-increase"], protocolAdvice: [] };
const serverPath = "/api/v1/projects/project/servers/server/";
const autofill = serverPath + "conformance-autofill";
const run = serverPath + "conformance-runs";
const checkId = settings.protocol[0];
const proposal = {
  toolName: "export_report",
  arguments: { reportId: "current" },
};
const execute = vi.fn();
const catalog: Catalog = {
  tools: [
    {
      name: "list_reports",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: true },
    },
    {
      name: "get_secret",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: true },
    },
    {
      name: "delete_report",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: false },
    },
    {
      name: "export_report",
      inputSchema: {
        type: "object",
        properties: { reportId: { type: "string" } },
        required: ["reportId"],
      },
    },
  ],
  prompts: [],
  events: [],
  version: "2026-07-28",
  fingerprint: "one",
  execute,
};
function post(path: string, body: object) {
  return app.request(path, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer signed-in",
    },
    body: JSON.stringify(body),
  });
}
const history = [{ ...proposal, behaviors: ["progress-multiple"] }];

describe("Conformance Autofill routes", () => {
  let status: string;
  let draft: Draft;
  let fingerprint: string;
  const backend = vi.fn();
  beforeEach(() => {
    vi.stubEnv("CONVEX_URL", "https://demo.convex.cloud");
    vi.stubEnv("CONVEX_HTTP_URL", "https://demo.convex.site");
    vi.clearAllMocks();
    status = "pending";
    fingerprint = "one";
    saved.mockResolvedValue({
      selection: settings,
      probes: {},
      runTimeoutSeconds: 40,
    });
    authorize.mockResolvedValue({
      oauthCredentialId: "selected",
      serverConfig: {},
    });
    start.mockImplementation(async ({ prepared }) => {
      await prepared.claim();
      return { runId: "run" };
    });
    catalogFor.mockImplementation(
      async (_c, _api, request: Target, callback) => {
        expect(request.connectionId).toEqual("selected");
        return callback({ ...catalog, fingerprint }, target, "Reports");
      },
    );
    backend.mockImplementation(async (url: string, init: RequestInit) => {
      const data = JSON.parse(String(init.body));
      switch (url.split("/").pop()) {
        case "context":
          return Response.json({ history, corrections: [] });
        case "prepare":
          draft = JSON.parse(data.draft);
          return Response.json({
            planId: "plan",
            expiresAt: Date.now() + 60000,
          });
        case "review":
          return Response.json({
            ...target,
            draft: JSON.stringify(draft),
            status,
            expiresAt: Date.now() + 60000,
          });
        case "decide":
          status = data.approve ? "approved" : "denied";
          return Response.json({ ok: true });
        case "claim":
          status = "claimed";
          return Response.json({
            draft: JSON.stringify(draft),
            replayed: false,
          });
        default:
          throw new Error("Unexpected backend operation: " + url);
      }
    });
    vi.stubGlobal("fetch", backend);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const body = { connectionId: "selected", suites: ["protocol"] };
  const reference = { planId: "plan" };
  it("only hands the approved snapshot to the runner and keeps values out of agent responses", async () => {
    const prepared = await post(autofill, body);
    expect(prepared.status).toEqual(200);
    const response = await prepared.json();
    expect(response).toMatchObject({
      status: "pending",
      ...reference,
      checks: [{ source: "ai", checkId }],
    });
    expect(JSON.stringify(response)).not.toContain("current");
    expect((await post(run, reference)).status).toEqual(409);
    expect(
      (await post(run, { ...reference, settings: "none" })).status,
    ).toEqual(400);
    expect(start).not.toHaveBeenCalled();
    expect((await post("/inspector/review", reference)).status).toEqual(200);
    expect(
      (await post("/inspector/decide", { ...reference, approve: true })).status,
    ).toEqual(200);
    expect(status).toEqual("approved");
    saved.mockRejectedValue(new Error("Saved defaults changed after preview"));
    expect((await post(run, reference)).status).toEqual(202);
    expect(status).toEqual("claimed");
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        externalRunId: "autofill:plan",
        suites: ["protocol"],
        prepared: expect.objectContaining({
          probes: expect.objectContaining({ progressProbe: proposal }),
        }),
      }),
    );
    expect(execute).not.toHaveBeenCalled();
  });
  it("refuses a different catalog before approval and after approval", async () => {
    await post(autofill, body);
    fingerprint = "new";
    expect(
      (await post("/inspector/decide", { ...reference, approve: true })).status,
    ).toEqual(409);
    expect(status).toEqual("pending");
    status = "approved";
    expect((await post(run, reference)).status).toEqual(409);
    expect(start).not.toHaveBeenCalled();
  });
  it("tracks corrections only in the reviewed Inspector draft", async () => {
    const inputs = {
      ...target,
      serverName: "Reports",
      suites: ["protocol"],
      selection: settings,
    };
    const prepared = await post("/inspector", inputs);
    expect(prepared.status).toBe(200);
    const edit = { ...proposal, arguments: { reportId: "fixed" } };
    const reviewed = await post("/inspector", {
      ...inputs,
      previousPlanId: "plan",
      probes: { progressProbe: edit },
    });
    expect(reviewed.status).toBe(200);
    expect(draft.corrections).toEqual([
      { checkId, ...edit, rejected: proposal },
    ]);
    expect(draft.checks[0].source).toBe("manual");
    expect(status).toBe("pending");
    await post("/inspector/decide", { ...reference, approve: false });
    expect(status).toBe("denied");
    expect((await post(run, reference)).status).toBe(409);
    expect(start).not.toHaveBeenCalled();
  });
  it("rejects a local-only caller before contacting any tools or the backend", async () => {
    expect(
      (await post("/local", { projectId: "p", serverName: "Reports" })).status,
    ).toEqual(401);
    expect(catalogFor).not.toHaveBeenCalled();
    expect(backend).not.toHaveBeenCalled();
  });
  it("reuses identifiers from another tool on the selected account and ignores unbound project defaults", async () => {
    saved.mockResolvedValueOnce({
      selection: settings,
      probes: {
        progressProbe: {
          ...proposal,
          arguments: { reportId: "other-account" },
        },
      },
    });
    backend
      .mockResolvedValueOnce(
        Response.json({
          history: [
            { toolName: "get_report", arguments: proposal.arguments },
            { toolName: proposal.toolName, behaviors: ["progress-multiple"] },
          ],
          corrections: [],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          lookups: [],
          suggestions: [{ checkId, ...proposal }],
        }),
      );
    expect((await post(autofill, body)).status).toBe(200);
    expect(draft.probes.progressProbe).toEqual(proposal);
    expect(JSON.stringify(draft)).not.toContain("other-account");
    expect(execute).not.toHaveBeenCalled();
  });
  it("discovers values only on this account before proposing a write", async () => {
    execute.mockResolvedValue({
      structuredContent: { reports: [{ id: "found" }] },
    });
    backend
      .mockResolvedValueOnce(
        Response.json({
          history: [
            { toolName: proposal.toolName, behaviors: ["progress-multiple"] },
          ],
          corrections: [],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          lookups: [{ toolName: "list_reports", arguments: {} }],
          suggestions: [],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          lookups: [],
          suggestions: [
            {
              checkId,
              toolName: proposal.toolName,
              arguments: { reportId: "found" },
            },
          ],
        }),
      );
    expect((await post(autofill, body)).status).toBe(200);
    expect(execute).toHaveBeenCalledExactlyOnceWith("list_reports", {});
    expect(draft.checks[0]).toMatchObject({
      source: "ai",
      mayWrite: true,
      arguments: { reportId: "found" },
    });
    expect(start).not.toHaveBeenCalled();
  });
  it("keeps unverified inputs empty even if the model supplied a plausible ID", async () => {
    backend
      .mockResolvedValueOnce(
        Response.json({
          history: [
            { toolName: proposal.toolName, behaviors: ["progress-multiple"] },
          ],
          corrections: [],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          lookups: [],
          suggestions: [
            {
              checkId,
              toolName: proposal.toolName,
              arguments: { reportId: "guessed" },
            },
          ],
        }),
      );
    expect((await post(autofill, body)).status).toBe(200);
    expect(draft.checks[0].source).toBe("missing");
    expect(JSON.stringify(draft)).not.toContain("guessed");
  });
  it("runs only verified read lookups and keeps unrelated text and secrets out of evidence", async () => {
    execute.mockResolvedValue({
      structuredContent: {
        reports: [{ id: "ok", accessToken: "private", body: "text" }],
      },
    });
    const rows = await readAutofillEvidence(
      catalog,
      [],
      ["delete_report", "get_secret", "list_reports"].map((toolName) => ({
        toolName,
        arguments: {},
      })),
    );
    expect(rows).toEqual([
      { toolName: "list_reports", result: { reports: [{ id: "ok" }] } },
    ]);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

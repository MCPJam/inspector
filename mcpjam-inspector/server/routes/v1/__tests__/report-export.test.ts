import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { acmeNotesReport } from "@/shared/__fixtures__/evaluation-report";

/**
 * `POST /projects/:projectId/reports/:reportId/export`: which version it
 * prints, that a stored PDF is returned instead of printed again, and how
 * each refusal reaches the caller.
 */

const mocks = vi.hoisted(() => ({
  backend: vi.fn(),
  render: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("convex/browser", async () => {
  const { getFunctionName } = await import("convex/server");
  const call = (ref: FunctionReference<"query" | "mutation">, args: unknown) =>
    mocks.backend(getFunctionName(ref), args);
  return {
    ConvexHttpClient: class {
      setAuth() {}
      query(ref: FunctionReference<"query">, args: unknown) {
        return call(ref, args);
      }
      mutation(ref: FunctionReference<"mutation">, args: unknown) {
        return call(ref, args);
      }
    },
  };
});

vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-jwt",
}));

vi.mock("../../../services/evaluation-report-pdf/render.js", () => ({
  renderEvaluationReportPdf: mocks.render,
}));

import reportExport from "../report-export.js";
import { v1OnError } from "../envelope.js";

const PROJECT = "projaxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const REPORT = "reptaxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const PATH = `/api/v1/projects/${PROJECT}/reports/${REPORT}/export`;
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
const uploadPath = (version: number) =>
  `https://backend.example/web/uploads/blob?purpose=report-pdf&reportId=${REPORT}&version=${version}`;
const PUBLISHED_AT = 1_765_360_000_000;

type Row = {
  reportId: string;
  version: number;
  status: "draft" | "published";
  createdAt: number;
  publishedAt: number | null;
  documentUrl: string;
  pdfUrl: string | null;
};

const row = (version: number, patch: Partial<Row> = {}): Row => ({
  reportId: REPORT,
  version,
  status: "published",
  createdAt: PUBLISHED_AT - 1000,
  publishedAt: PUBLISHED_AT,
  documentUrl: `https://storage.example/v${version}.json`,
  pdfUrl: null,
  ...patch,
});

let versions: Row[] = [];
let reportProject: string | null = PROJECT;

function post(body?: unknown) {
  const app = new Hono();
  app.onError(v1OnError);
  app.route("/api/v1", reportExport);
  return app.request(PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });

function calls(name: string) {
  return mocks.backend.mock.calls.filter(([called]) => called === name);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CONVEX_URL", "https://convex.example.com");
  vi.stubEnv("CONVEX_HTTP_URL", "https://backend.example");
  reportProject = PROJECT;
  versions = [row(1), row(2), row(3, { status: "draft", publishedAt: null })];
  mocks.backend.mockImplementation(
    async (
      name: string,
      args: { reportId: string; version: number; beforeVersion?: number },
    ) => {
      switch (name) {
        case "reports:get":
          return (
            reportProject && {
              reportId: args.reportId,
              projectId: reportProject,
            }
          );
        case "reports:listVersions":
          return versions
            .filter((item) => item.version < (args.beforeVersion ?? Infinity))
            .sort((a, b) => b.version - a.version)
            .slice(0, 100);
        case "reports:attachPdf":
          return {
            ...row(args.version),
            pdfUrl: `https://storage.example/v${args.version}.pdf`,
          };
        default:
          throw new Error(`unexpected ${name}`);
      }
    },
  );
  mocks.render.mockResolvedValue(PDF);
  mocks.fetch.mockImplementation(async (url: string) =>
    url.startsWith("https://backend.example/web/uploads/blob?")
      ? json({ storageId: "storage_1" })
      : json(acmeNotesReport()),
  );
  vi.stubGlobal("fetch", mocks.fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("POST /projects/:projectId/reports/:reportId/export", () => {
  it("prints the newest published version and stores the file on it", async () => {
    const res = await post();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      reportId: REPORT,
      version: 2,
      fileName: "evaluation-report-v2.pdf",
      url: "https://storage.example/v2.pdf",
      reused: false,
    });
    expect(mocks.fetch).toHaveBeenCalledWith(
      "https://storage.example/v2.json",
      expect.anything(),
    );
    expect(mocks.render).toHaveBeenCalledWith(acmeNotesReport(), {
      version: 2,
      publishedAt: PUBLISHED_AT,
    });
    const [uploadUrl, upload] = mocks.fetch.mock.calls[1]!;
    expect(uploadUrl).toBe(uploadPath(2));
    expect(upload.method).toBe("POST");
    expect(upload.headers).toEqual({
      "Content-Type": "application/pdf",
      Authorization: "Bearer convex-jwt",
    });
    expect(new Uint8Array(await upload.body.arrayBuffer())).toEqual(PDF);
    expect(calls("reports:attachPdf")).toEqual([
      [
        "reports:attachPdf",
        { reportId: REPORT, version: 2, storageId: "storage_1" },
      ],
    ]);
  });

  it("returns the stored file without printing it again", async () => {
    versions[1] = row(2, { pdfUrl: "https://storage.example/stored.pdf" });

    const res = await post();

    expect(await res.json()).toMatchObject({
      version: 2,
      url: "https://storage.example/stored.pdf",
      reused: true,
    });
    expect(mocks.render).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("prints the version asked for", async () => {
    const res = await post({ version: 1 });

    expect(await res.json()).toMatchObject({
      version: 1,
      fileName: "evaluation-report-v1.pdf",
    });
  });

  it.each([
    [
      "a draft",
      { version: 3 },
      409,
      "Version 3 is a draft. Publish it at checkpoint 3 before exporting it.",
    ],
    [
      "a version that doesn't exist",
      { version: 9 },
      404,
      "This report has no version 9. Read the report to see its versions.",
    ],
  ])("refuses %s", async (_label, body, status, message) => {
    const res = await post(body);

    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ message });
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it("refuses a report with nothing published yet", async () => {
    versions = [row(1, { status: "draft", publishedAt: null })];

    const res = await post();

    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      code: "CONFLICT",
      message:
        "Publish a version at checkpoint 3 before exporting this report.",
    });
  });

  it.each([
    ["in another project", "projbxxxxxxxxxxxxxxxxxxxxxxxxxxx"],
    ["that doesn't exist", null],
  ])("answers 404 for a report %s", async (_label, project) => {
    reportProject = project;

    const res = await post();

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: "NOT_FOUND" });
    expect(calls("reports:listVersions")).toEqual([]);
  });

  it("answers a masked membership refusal as the same 404", async () => {
    mocks.backend.mockRejectedValueOnce(new Error("Server Error"));

    const res = await post();

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({
      code: "NOT_FOUND",
      message:
        "This report was not found in this project. Check the report ID and try again.",
    });
  });

  it("answers the beta gate's refusal", async () => {
    mocks.backend.mockRejectedValueOnce(
      new ConvexError({
        code: "FEATURE_UNAVAILABLE",
        feature: "evaluation-reports",
        message: "Evaluation reports are in beta.",
      }),
    );

    const res = await post();

    expect(res.status).toBe(403);
  });

  it("says how to install Chromium where the Inspector has none", async () => {
    mocks.render.mockResolvedValue(null);

    const res = await post();

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: "FEATURE_NOT_SUPPORTED",
      message:
        "Install Chromium on the Inspector server with npx playwright install chromium, then export the PDF again.",
    });
    expect(calls("reports:attachPdf")).toEqual([]);
  });

  it("refuses a version this Inspector can't read", async () => {
    mocks.fetch.mockResolvedValue(json({ contractVersion: "9.0.0" }));

    const res = await post();

    expect(res.status).toBe(409);
    expect(mocks.render).not.toHaveBeenCalled();
  });

  it("answers a failed upload as a failed export", async () => {
    mocks.fetch.mockImplementation(async (url: string) =>
      url.startsWith("https://backend.example/web/uploads/blob?")
        ? json({ error: "nope" }, 500)
        : json(acmeNotesReport()),
    );

    const res = await post();

    expect(res.status).toBe(500);
    expect(calls("reports:attachPdf")).toEqual([]);
  });

  it("finds an older publication after a full page of drafts", async () => {
    const ready = row(1, { pdfUrl: "https://storage.example/first.pdf" });
    versions = [
      ready,
      ...Array.from({ length: 100 }, (_, i) =>
        row(i + 2, { status: "draft", publishedAt: null }),
      ),
    ];
    expect(await (await post()).json()).toMatchObject({
      version: 1,
      url: ready.pdfUrl,
      reused: true,
    });
    expect(calls("reports:listVersions")).toHaveLength(2);
  });

  it.each(["upload", "attach", "lost attach reply"])(
    "reuses a simultaneous export that wins during %s",
    async (phase) => {
      const winner = row(2, { pdfUrl: "https://storage.example/winner.pdf" });
      const initial = mocks.backend.getMockImplementation()!;
      if (phase !== "upload") {
        mocks.backend.mockImplementation((name, args) => {
          if (name === "reports:attachPdf") {
            versions[1] = winner;
            if (phase === "lost attach reply")
              throw new TypeError("Connection closed");
            throw new ConvexError({
              code: "CONFLICT",
              message: "Version already has a PDF.",
            });
          }
          return initial(name, args);
        });
      } else {
        mocks.fetch.mockImplementation(async (url: string) => {
          if (url === uploadPath(2)) {
            versions[1] = winner;
            return json(
              {
                ok: false,
                code: "FORBIDDEN",
                error: "Version already has a PDF.",
              },
              403,
            );
          }
          return json(acmeNotesReport());
        });
      }
      expect(await (await post()).json()).toMatchObject({
        version: 2,
        url: winner.pdfUrl,
        reused: true,
      });
    },
  );

  it("preserves the upload retry period", async () => {
    mocks.fetch.mockImplementation(async (url: string) =>
      url === uploadPath(2)
        ? new Response(
            JSON.stringify({
              code: "RATE_LIMITED",
              error: "Wait one minute before uploading.",
            }),
            { status: 429, headers: { "Retry-After": "60" } },
          )
        : json(acmeNotesReport()),
    );
    const res = await post();
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(calls("reports:attachPdf")).toHaveLength(0);
  });

  it.each([
    ["an unknown field", { version: 1, format: "docx" }],
    ["a version below 1", { version: 0 }],
  ])("refuses %s before calling the backend", async (_label, body) => {
    const res = await post(body);

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(mocks.backend).not.toHaveBeenCalled();
  });
});

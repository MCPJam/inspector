/** The report routes the Reports tab writes through, and what their failures say. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT_ID, answer, at, postedBody } from "./report-fixtures";

const authFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session-token", () => ({ authFetch }));

import {
  REPORTS_ROUTE,
  REPORT_CONTINUE_ROUTE,
  ReportRequestError,
  continueReport,
  createReport,
} from "../report-api";

beforeEach(() => {
  authFetch.mockReset();
});

describe("report routes", () => {
  it("names the routes the Inspector server serves", () => {
    expect(REPORTS_ROUTE).toBe("/api/v1/projects/:projectId/reports");
    expect(REPORT_CONTINUE_ROUTE).toBe(
      "/api/v1/projects/:projectId/reports/:reportId/continue",
    );
  });

  it("starts a report with a JSON POST and returns the report", async () => {
    authFetch.mockResolvedValue(answer(at.coverage()));
    const body = {
      serverId: "srv_notes",
      productName: "Acme Notes",
      website: "https://acme-notes.example/",
      idempotencyKey: "key-1",
    };
    await expect(createReport(PROJECT_ID, body)).resolves.toMatchObject({
      reportId: "rep_1",
    });
    expect(authFetch).toHaveBeenCalledWith("/api/v1/projects/proj_1/reports", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  });

  it("continues a report at its own path, escaping ids", async () => {
    authFetch.mockResolvedValue(answer(at.launching()));
    await continueReport(PROJECT_ID, "rep/1", {
      step: "launching",
      action: "retry",
    });
    expect(authFetch.mock.calls[0][0]).toBe(
      "/api/v1/projects/proj_1/reports/rep%2F1/continue",
    );
    expect(postedBody(authFetch.mock.calls)).toEqual({
      step: "launching",
      action: "retry",
    });
  });
});

describe("failed writes", () => {
  const retry = () =>
    continueReport(PROJECT_ID, "rep_1", { step: "launching", action: "retry" });

  it("says when MCPJam didn't answer, keeping the cause", async () => {
    const cause = new TypeError("Failed to fetch");
    authFetch.mockRejectedValue(cause);
    const error = await retry().catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ReportRequestError);
    expect(error).toMatchObject({
      message: "MCPJam didn't answer. Check your connection and try again.",
      status: 0,
      cause,
    });
  });

  it("passes on the server's own sentence and code", async () => {
    authFetch.mockResolvedValue(
      answer(
        { code: "conflict", message: "Checkpoint 2 was already approved." },
        409,
      ),
    );
    await expect(retry()).rejects.toMatchObject({
      message: "Checkpoint 2 was already approved.",
      status: 409,
      code: "conflict",
    });
  });

  it("names the status when the answer isn't JSON", async () => {
    authFetch.mockResolvedValue(
      new Response("<html>Bad gateway</html>", { status: 502 }),
    );
    await expect(retry()).rejects.toMatchObject({
      message: "MCPJam answered with an error (502). Try again.",
      status: 502,
    });
  });

  it("refuses an answer that isn't a report", async () => {
    authFetch.mockResolvedValue(answer({ ok: true }));
    await expect(retry()).rejects.toMatchObject({
      message:
        "Couldn't read MCPJam's answer. Reload the page to see where the report is.",
    });
  });
});

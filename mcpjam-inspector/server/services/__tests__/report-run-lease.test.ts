import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Context } from "hono";
import { setRequestLocal } from "../../middleware/request-local.js";
import {
  reportRunLeaseForRequest,
  reportConformanceTokenForRequest,
} from "../report-run-lease.js";

const RUN = { projectId: "project", runId: "run" };
const SCOPE = {
  projectId: RUN.projectId,
  reportId: "report",
  journeyRunId: RUN.runId,
};
const NOW = 100_000;
const DEADLINE = NOW + 120_000;
const fetchMock = vi.fn<typeof fetch>();
const named = vi.fn(async () => "report-bearer");
async function context(
  method: "reports_oauth" | "workos_agent",
  scope: { projectId?: string; reportId?: string } = SCOPE,
) {
  let saved: Context | undefined;
  const app = new Hono().get("/", (c) => {
    c.set("authMethod", method);
    setRequestLocal(c, "reportsGrant", {
      organizationId: "org",
      ...scope,
      bearer: named,
    });
    saved = c;
    return c.text("ok");
  });
  await app.request("/");
  if (!saved) throw new Error("Missing test request");
  return saved;
}
const reply = (fields: Record<string, unknown> = {}) =>
  Response.json({
    ...SCOPE,
    token: "run-bearer",
    lease: "opaque-lease",
    expiresAt: NOW + 20_000,
    deadline: DEADLINE,
    ...fields,
  });
async function bind(c: Context) {
  const factory = reportRunLeaseForRequest(c, RUN.projectId);
  if (!factory) throw new Error("Expected a Reports bearer factory");
  return factory(RUN);
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  named.mockReset().mockResolvedValue("report-bearer");
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("CONVEX_HTTP_URL", "https://disposable.test");
  vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "service-peer");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("preserves ordinary launches and refuses a Reports request without its named grant", async () => {
  expect(
    reportRunLeaseForRequest(await context("workos_agent"), "project"),
  ).toBeUndefined();
  const unbound = await context("reports_oauth", { projectId: "project" });
  expect(() => reportRunLeaseForRequest(unbound, "project")).toThrow();
  const bound = await context("reports_oauth");
  expect(() => reportRunLeaseForRequest(bound, "different")).toThrow();
  await expect(
    reportRunLeaseForRequest(
      bound,
      "project",
    )?.({ ...RUN, projectId: "other" }),
  ).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});
it("exchanges a named approval once, then renews only the same accepted run after chat has expired", async () => {
  fetchMock.mockResolvedValueOnce(reply());
  const getBearer = await bind(await context("reports_oauth"));
  expect(await getBearer()).toBe("run-bearer");
  const [url, init] = fetchMock.mock.calls[0]!;
  expect(String(url)).toBe("https://disposable.test/web/report-run-lease");
  expect(init?.redirect).toBe("error");
  expect(init?.headers).toMatchObject({
    authorization: "Bearer report-bearer",
    "x-inspector-service-token": "service-peer",
  });
  expect(JSON.parse(String(init?.body))).toEqual(SCOPE);
  vi.setSystemTime(NOW + 21_000);
  named.mockRejectedValueOnce(new Error("Chat expired"));
  fetchMock.mockResolvedValueOnce(
    reply({ token: "renewed", lease: undefined, expiresAt: DEADLINE }),
  );
  expect(await Promise.all([getBearer(), getBearer()])).toEqual([
    "renewed",
    "renewed",
  ]);
  expect(named).toHaveBeenCalledTimes(1);
  const [renewUrl, renewal] = fetchMock.mock.calls[1]!;
  expect(String(renewUrl)).toBe(
    "https://disposable.test/web/report-run-lease/renew",
  );
  expect(renewal?.headers).not.toHaveProperty("authorization");
  expect(JSON.parse(String(renewal?.body))).toEqual({ lease: "opaque-lease" });
  vi.setSystemTime(DEADLINE);
  await expect(getBearer()).rejects.toMatchObject({ status: 403 });
  expect(fetchMock).toHaveBeenCalledTimes(2);
});
it.each([
  { reportId: "other" },
  { projectId: "other" },
  { journeyRunId: "other" },
  { lease: undefined },
  { expiresAt: NOW },
  { expiresAt: DEADLINE + 1 },
])(
  "fails closed when the initial exchange cannot attest this run",
  async (fields) => {
    fetchMock.mockResolvedValue(reply(fields));
    await expect(bind(await context("reports_oauth"))).rejects.toMatchObject({
      status: 403,
    });
  },
);
it.each([
  { deadline: DEADLINE + 1 },
  { lease: "replacement" },
  { reportId: "other" },
])(
  "rejects a renewal that changes the accepted scope, lease, or hard deadline",
  async (fields) => {
    fetchMock
      .mockResolvedValueOnce(reply())
      .mockResolvedValueOnce(reply({ expiresAt: DEADLINE, ...fields }));
    const getBearer = await bind(await context("reports_oauth"));
    vi.setSystemTime(NOW + 21_000);
    await expect(getBearer()).rejects.toMatchObject({ status: 403 });
  },
);
it("propagates revocation without disclosing service responses or reverting to the caller token", async () => {
  fetchMock
    .mockResolvedValueOnce(reply())
    .mockResolvedValueOnce(new Response("private message", { status: 403 }));
  const getBearer = await bind(await context("reports_oauth"));
  vi.setSystemTime(NOW + 21_000);
  await expect(getBearer()).rejects.toThrow(
    "This evaluation is no longer authorized",
  );
  expect(named).toHaveBeenCalledTimes(1);
});

it("issues one short execution credential for the exact accepted protocol run", async () => {
  const result = {
    projectId: "project",
    reportId: "report",
    conformanceRunId: "protocol",
    token: "protocol-worker",
    expiresAt: NOW + 60_000,
  };
  fetchMock.mockResolvedValueOnce(Response.json(result));
  const bind = reportConformanceTokenForRequest(
    await context("reports_oauth"),
    RUN.projectId,
  );
  expect(await bind?.("protocol")).toBe("protocol-worker");
  const [url, init] = fetchMock.mock.calls[0]!;
  expect(String(url)).toBe(
    "https://disposable.test/web/report-conformance-token",
  );
  expect(init?.headers).toMatchObject({
    authorization: "Bearer report-bearer",
  });
  expect(JSON.parse(String(init?.body))).toEqual({
    projectId: "project",
    reportId: "report",
    conformanceRunId: "protocol",
  });
  for (const fields of [
    { conformanceRunId: "other" },
    { reportId: "other" },
    { expiresAt: NOW },
    { expiresAt: NOW + 6 * 60_000 + 1 },
  ]) {
    fetchMock.mockResolvedValueOnce(Response.json({ ...result, ...fields }));
    await expect(bind?.("protocol")).rejects.toMatchObject({ status: 403 });
  }
  expect(
    reportConformanceTokenForRequest(
      await context("workos_agent"),
      RUN.projectId,
    ),
  ).toBeUndefined();
});

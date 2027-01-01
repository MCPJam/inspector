import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import { buildStrictLogRow } from "../strict-log";

it("attributes middleware responses only to matching catalogued handler patterns", async () => {
  const result = await checkProperty(
    (draw) => {
      const target = draw.pick([
        { method: "POST", path: "/api/web/tools/list" },
        { method: "POST", path: "/api/web/tools/execute" },
        { method: "POST", path: "/api/web/servers/validate" },
        { method: "GET", path: "/api/v1/me/features" },
        { method: "POST", path: "/api/v1/chat-sessions/messages" },
        { method: "GET", path: "/api/web/score/runs/:token" },
      ]);
      const mount = target.path.startsWith("/api/web/")
        ? "/api/web/*"
        : "/api/v1/*";
      const variant = draw.pick([
        "matched",
        "method",
        "raw",
        "other mount",
        "handler",
        "payload",
        "wildcard",
      ]);
      draw.saw(variant);
      const route = variant === "handler" ? "/api/web/chat-v2" : mount;
      const method = variant === "method" ? "DELETE" : target.method;
      const targetRoute = {
        matched: target.path,
        method: target.path,
        raw:
          target.path +
          "/PRIVATE" +
          draw.many(10, () => draw.pick(["?", "/", "x"])).join(""),
        "other mount":
          mount === "/api/web/*" ? "/api/v1/me/features" : "/api/web/chat-v2",
        handler: target.path,
        payload: undefined,
        wildcard: "/api/*",
      }[variant];
      const row = buildStrictLogRow(
        draw.pick(["http.request.completed", "http.request.failed"]),
        { method, route, targetRoute },
        { statusCode: draw.pick([401, 429, 503]), targetRoute: target.path },
      );
      expect(row.route).toBe(variant === "matched" ? target.path : route);
      expect(row).not.toHaveProperty("targetRoute");
      expect(JSON.stringify(row)).not.toContain("PRIVATE");
    },
    { runs: 300, seed: 2644, maxMs: 100 },
  );
  expect(Object.keys(result.saw)).toHaveLength(7);
});

it("keeps environment handler templates and rejects raw paths for every method", async () => {
  const mount = "/api/web/environments/*";
  const pattern =
    "/api/web/environments/:environmentId/:surface{(?:tools|events)}";
  const result = await checkProperty(
    (draw) => {
      const method = draw.pick(["GET", "POST", "HEAD", "DELETE"]);
      const early = draw.pick([false, true]);
      const kind = draw.pick(["template", "concrete", "suffixed"]);
      const target =
        kind === "template"
          ? pattern
          : kind === "concrete"
            ? "/api/web/environments/PRIVATE/tools"
            : pattern + "/PRIVATE";
      const row = buildStrictLogRow(
        early ? "http.request.failed" : "http.request.completed",
        {
          method,
          route: early ? mount : target,
          ...(early ? { targetRoute: target } : {}),
        },
        { statusCode: early ? 503 : 200, targetRoute: pattern },
      );
      expect(row.method).toBe(method);
      const allowed = kind === "template" && method !== "DELETE";
      draw.saw(allowed ? "kept" : "rejected");
      expect(row.route).toBe(
        allowed ? pattern : early ? mount : "unknown_route",
      );
      expect(row).not.toHaveProperty("targetRoute");
      expect(JSON.stringify(row)).not.toContain("PRIVATE");
    },
    { everyCase: true, maxCases: 24, maxMs: 100 },
  );
  expect(result.cases).toBe(24);
  expect(result.saw).toEqual({ kept: 6, rejected: 18 });
});

it("keeps the exact Bench middleware route unless the method and target agree", async () => {
  const mount = "/api/web/bench/runs/*";
  const result = await checkProperty(
    (draw) => {
      const cancel = draw.pick([false, true]);
      const template = "/api/web/bench/runs/:runId" + (cancel ? "/cancel" : "");
      const method = cancel ? "POST" : "GET";
      const kind = draw.pick(["valid", "concrete", "query", "method", "other"]);
      const targetRoute = {
        valid: template,
        concrete: template.replace(":runId", "PRIVATE"),
        query: template + "?secret=PRIVATE",
        method: template,
        other: "/api/web/tools/list",
      }[kind];
      const statusCode = draw.pick([401, 429]);
      const row = buildStrictLogRow(
        "http.request.completed",
        { route: mount, method: kind === "method" ? "DELETE" : method, targetRoute },
        { statusCode, targetRoute: template },
      );
      expect(row.route).toBe(kind === "valid" ? template : mount);
      expect(row).not.toHaveProperty("targetRoute");
      expect(JSON.stringify(row)).not.toContain("PRIVATE");
      draw.saw(kind === "valid" ? "handler" : "mount");
    },
    { everyCase: true, maxCases: 20, maxMs: 100 },
  );
  expect(result.cases).toBe(20);
  expect(result.saw).toEqual({ handler: 4, mount: 16 });
});

it("distinguishes an all-method handler from an exact middleware registration", async () => {
  const result = await checkProperty(
    (draw) => {
      const method = draw.pick(["POST", "DELETE", "GET", "HEAD"]);
      const route = "/api/web/*";
      const kind = draw.pick(["check", "all", "raw"]);
      const targetRoute = {
        check: "/api/web/servers/validate",
        all: "/api/web/mock-mcp/:mockId",
        raw: "/api/web/mock-mcp/PRIVATE",
      }[kind];
      const row = buildStrictLogRow(
        "http.request.completed",
        { method, route, targetRoute },
        { statusCode: 401 },
      );
      const allowed = kind === "all" || (kind === "check" && method === "POST");
      expect(row.route).toBe(allowed ? targetRoute : route);
      expect(JSON.stringify(row)).not.toContain("PRIVATE");
      draw.saw(allowed ? "handler" : "mount");
    },
    { everyCase: true, maxCases: 12, maxMs: 100 },
  );
  expect(result.cases).toBe(12);
  expect(result.saw).toEqual({ handler: 5, mount: 7 });
});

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

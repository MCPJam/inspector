import { checkProperty } from "@mcpjam/testing/property";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChatTurnStop, readChatTurnStop } from "../chat-turn-stop.js";
import { requestLogContextMiddleware } from "../../middleware/request-log-context.js";
import { logger } from "../logger.js";
import { readRequestTrace } from "../request-trace.js";

const rows = vi.hoisted(() => new Array<Record<string, unknown>>());
vi.mock("../../config.js", () => ({ HOSTED_MODE: true }));
vi.mock("@axiomhq/js", () => ({
  Axiom: class {
    ingest(_dataset: string, events: Record<string, unknown>[]) {
      rows.push(...events);
    }
    async flush() {}
  },
}));
beforeEach(() => {
  vi.stubEnv("AXIOM_TOKEN", "fixture");
  vi.stubEnv("DO_NOT_TRACK", "0");
  vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "0");
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("ENVIRONMENT", "prod");
});
afterEach(() => vi.unstubAllEnvs());

const forged = {
  chatStopSource: "private.invalid",
  chatStopPhase: "private.invalid",
  chatBudgetMs: 123,
};

it.each([
  "/api/v1/chat-sessions/messages",
  "/api/v1/chat-sessions/turns/:turnId/approvals",
  "/api/v1/chat-sessions/turns/:turnId/inputs",
])(
  "limits stop evidence to the matching terminal and local root on %s",
  async (route) => {
    const { saw, cases } = await checkProperty(
      async (draw) => {
        rows.length = 0;
        const target = draw.pick([
          "matching",
          "other-route",
          "other-template",
          "other-method",
          "status",
          "code",
          "other-request",
        ]);
        const source = draw.pick([
          "valid",
          "no-snapshot",
          "no-budget",
          "bad-budget",
          "early-deadline",
          "setup-with-budget",
        ]);
        const path =
          target === "other-route"
            ? "/api/v1/projects"
            : target === "other-template"
              ? "/api/v1/chat-sessions/turns/:turnId/unknown"
              : route;
        const url = path.replace(":turnId", "private.invalid");
        const method = target === "other-method" ? "GET" : "POST";
        const status = target === "status" ? 502 : 504;
        const code = target === "code" ? "INTERNAL_ERROR" : "TIMEOUT";
        const app = new Hono();
        app.use("/api/*", requestLogContextMiddleware);
        app.on(method, path, (c) => {
          const ctx = c.var.requestLogContext;
          if (!ctx) throw new Error("missing context");
          const stop = new ChatTurnStop();
          if (source !== "early-deadline" && source !== "no-budget")
            stop.arm(source === "bad-budget" ? 123 : 90_000);
          if (source === "no-budget") stop.phase = "engine";
          if (source === "setup-with-budget") stop.phase = "setup";
          if (source !== "no-snapshot") stop.observe("turn_deadline");
          if (target !== "other-request" || !c.req.header("second"))
            stop.recordTimeout(c);
          // These fields are never taken from customer text, request context or
          // an intermediate event. The local root remains clean for Sentry too.
          c.set("requestLogContext", { ...ctx, ...forged });
          logger.event(
            "http.request.completed",
            { ...ctx, ...forged },
            { statusCode: 504, ...forged },
          );
          const trace = readRequestTrace(ctx);
          if (!trace) throw new Error("missing request trace");
          expect(trace).not.toHaveProperty("chatStopSource");
          if (source === "valid" && target === "matching") {
            const terminal = {
              event: "http.request.failed",
              method,
              statusCode: status,
              errorCode: code,
            };
            // Exercise the projection itself before strict logging could
            // normalize a raw ID or unregistered template to unknown_route.
            for (const other of [
              route + "/extra",
              route.replace(":turnId", ":id"),
              url,
            ]) {
              if (other !== route)
                expect(
                  readChatTurnStop(trace, { ...terminal, route: other }),
                ).toBeUndefined();
            }
          }
          c.set("webErrorMeta", {
            status,
            code,
            message: forged.chatStopSource,
          });
          return c.json({ code }, status);
        });
        await app.request(url, { method });
        if (target === "other-request") {
          rows.length = 0;
          await app.request(url, { method, headers: { second: "1" } });
        }
        const expected = target === "matching" && source === "valid";
        expect(rows).toHaveLength(2);
        if (expected) expect(rows[1]).toMatchObject({ method: "POST", route });
        for (const [index, row] of rows.entries()) {
          const evidence = Object.fromEntries(
            Object.entries(row).filter(([key]) => key.startsWith("chat")),
          );
          expect(evidence).toEqual(
            expected && index === 1
              ? {
                  chatStopSource: "turn_deadline",
                  chatStopPhase: "connect",
                  chatBudgetMs: 90_000,
                }
              : {},
          );
        }
        expect(JSON.stringify(rows)).not.toContain("private.invalid");
        draw.saw(expected ? "retained" : "omitted");
      },
      { everyCase: true, maxCases: 42 },
    );
    expect(cases).toBe(42);
    expect(saw).toEqual({ retained: 1, omitted: 41 });
  },
);

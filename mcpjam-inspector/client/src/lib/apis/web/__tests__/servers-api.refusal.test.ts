import { checkProperty } from "@mcpjam/testing/property";
import { expect, vi } from "vitest";
import { describeError } from "@mcpjam/sdk/browser";
import { inheritConnectionOrigin, connectionOrigin } from "@/lib/connection-origin";
import { serverCheckQueue } from "@/lib/server-check-queue";
import { itWithClock } from "@/test/clock";
import { WebApiError } from "../base";
import { validateHostedServer } from "../servers-api";

const { authFetch } = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock("@/lib/session-token", () => ({ authFetch }));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));

async function checkResponse(
  first: Response,
  flow: string,
  advance: (ms: number) => Promise<void>,
) {
  authFetch.mockReset().mockImplementation(
    async (_url: string, request: { onDispatch?: () => void }) => {
      request.onDispatch?.();
      return authFetch.mock.calls.length === 1
        ? first
        : Response.json({ success: true });
    },
  );
  const target = { projectId: "p", serverName: "s", serverId: "id" };
  const validate = (queueSignal?: AbortSignal) =>
    validateHostedServer("id", undefined, undefined, { ...target, queueSignal });
  const pending = (flow === "outer"
    ? serverCheckQueue.run({ ...target, identity: "connection" }, validate)
    : validate()).catch((error: unknown) => error);
  await advance(5000);
  return pending;
}

itWithClock(
  "reissues a validation only on a verified refusal, including with an outer queue",
  async ({ advance }) => {
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const flow = draw.pick(["direct", "outer"]);
        const reason = draw.pick(["UNAVAILABLE", "TIMEOUT", "FULL"]);
        const verdict = draw.pick([
          "absent", "trusted", "redirected", "wrong-header", "wrong-code", "wrong-status",
        ]);
        const unavailable = reason === "UNAVAILABLE";
        const status = unavailable !== (verdict === "wrong-status") ? 503 : 429;
        const code = status === 503 ? "INTERNAL_ERROR" : "RATE_LIMITED";
        const details = { reason: "SERVER_CHECK_QUEUE_" + reason, other: true };
        const first = Response.json({
          code: verdict === "wrong-code" ? "OTHER" : code,
          message: "private.invalid",
          origin: "mcpjam",
          details,
        }, { status, headers: { "Retry-After": "2", "x-request-id": "probe" } });
        if (verdict !== "absent")
          first.headers.set(
            "x-mcpjam-error-origin",
            verdict === "wrong-header" ? "user_server" : "mcpjam",
          );
        if (verdict === "redirected")
          Object.defineProperty(first, "redirected", { value: true });
        const result = await checkResponse(first, flow, advance);
        if (verdict === "trusted") {
          expect(authFetch).toHaveBeenCalledTimes(2);
          expect(result).toEqual({ success: true });
        } else {
          expect(authFetch).toHaveBeenCalledOnce();
          expect(result).toBeInstanceOf(WebApiError);
          if (result instanceof WebApiError) {
            const diagnostic = inheritConnectionOrigin(result, describeError(result));
            expect(connectionOrigin(diagnostic)).toBe("unknown");
          }
          expect(result).toMatchObject({
            status, details, message: "private.invalid", requestId: "probe",
          });
        }
        draw.saw(flow);
        draw.saw(reason);
        draw.saw(verdict);
      },
      { everyCase: true, maxCases: 36, maxMs: 2000 },
    );
    expect(cases).toBe(36);
    expect(saw).toEqual({
      direct: 18, outer: 18, UNAVAILABLE: 12, TIMEOUT: 12, FULL: 12,
      absent: 6, trusted: 6, redirected: 6, "wrong-header": 6, "wrong-code": 6, "wrong-status": 6,
    });
  },
);

itWithClock(
  "only an explicit 409 preemption can requeue a hosted check immediately",
  async ({ advance }) => {
    const { cases, saw } = await checkProperty(
      async (draw) => {
        const status = draw.pick([503, 429, 409]);
        const code = draw.pick(["OTHER", "SERVER_CHECK_PREEMPTED", "RATE_LIMITED"]);
        const redirected = draw.pick([false, true]);
        const flow = draw.pick(["direct", "outer"]);
        const expected = status === 409 && code === "SERVER_CHECK_PREEMPTED" && !redirected;
        const details = { reason: "SERVER_CHECK_PREEMPTED" };
        const response = Response.json(
          { code, details, message: "private.invalid" },
          { status, headers: { "Retry-After": "2" } },
        );
        if (redirected)
          Object.defineProperty(response, "redirected", { value: true });
        const result = await checkResponse(response, flow, advance);
        expect(authFetch).toHaveBeenCalledTimes(expected ? 2 : 1);
        if (expected) expect(result).toEqual({ success: true });
        else expect(result).toMatchObject({ status, code, details, message: "private.invalid" });
        draw.saw(expected ? "requeued" : "terminal");
        draw.saw(flow);
      },
      { everyCase: true, maxCases: 36, maxMs: 2000 },
    );
    expect(cases).toBe(36);
    expect(saw).toEqual({ direct: 18, outer: 18, requeued: 2, terminal: 34 });
  },
);

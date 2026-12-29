import { checkProperty } from "@mcpjam/testing/property";
import { describeError } from "@mcpjam/sdk/browser";
import { expect, it, vi } from "vitest";

const { authFetch, track } = vi.hoisted(() => ({
  authFetch: vi.fn(),
  track: vi.fn(),
}));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/session-token", () => ({ authFetch }));
vi.mock("@/lib/analytics", () => ({ track }));
import { createConnectOutcomeTracker } from "@/lib/connect-outcome-telemetry";
import { testConnection } from "../mcp-api";

it("reads the hosted route decision even when the internal error is redacted", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const header = draw.pick(["mcpjam", "ambiguous", "user_server", undefined]);
      const redirected = draw.pick([false, true]);
      const normalized = draw.pick([false, true]);
      const message = "An unexpected error occurred. Reference req-401.";
      const response = Response.json(
        {
          code: "INTERNAL_ERROR",
          message,
          origin: "mcpjam",
          ...(normalized && {
            normalized: {
              ...describeError(new Error(message)),
              requestId: "req-401",
            },
          }),
        },
        {
          status: 500,
          headers: header ? { "x-mcpjam-error-origin": header } : {},
        },
      );
      Object.defineProperty(response, "redirected", { value: redirected });
      authFetch.mockResolvedValueOnce(response);
      const result = await testConnection({ url: "https://private.invalid" }, "srv", {
        projectId: "project",
      });
      expect(authFetch.mock.calls.at(-1)?.[0]).toBe("/api/web/servers/validate");
      expect(result.success).toBe(false);
      createConnectOutcomeTracker().observe({
        type: "CONNECT_FAILURE",
        name: "srv",
        error: message,
        normalized: result.normalized,
      });
      const expected =
        header === "mcpjam" && !redirected && normalized ? "mcpjam" : "unknown";
      draw.saw(expected);
      expect(track.mock.calls.at(-1)?.[1].failure_origin).toBe(expected);
    },
    { everyCase: true, maxCases: 16, maxMs: 100 },
  );
  expect(saw).toEqual({ mcpjam: 1, unknown: 15 });
});

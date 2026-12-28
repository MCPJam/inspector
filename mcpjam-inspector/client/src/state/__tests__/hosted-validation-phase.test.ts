import { checkProperty } from "@mcpjam/testing/property";
import { expect, it, vi } from "vitest";
import { createConnectOutcomeTracker } from "@/lib/connect-outcome-telemetry";
import { reconnectServer, testConnection } from "../mcp-api";

const { track, authFetch } = vi.hoisted(() => ({
  track: vi.fn(),
  authFetch: vi.fn(),
}));
vi.mock("@/lib/config", () => ({ HOSTED_MODE: true }));
vi.mock("@/lib/analytics", () => ({ track }));
vi.mock("@/lib/session-token", () => ({ authFetch }));

it("keeps the validation phase and error class without guessing an upstream cause", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      const flow = draw.pick(["connect", "reconnect"]);
      const dispatched = draw.pick([false, true]);
      const queued = draw.pick([false, true]);
      const typed = draw.pick([false, true]);
      const message = "Failed to fetch";
      authFetch.mockImplementationOnce(
        async (url: string, options: { onDispatch?: () => void }) => {
          expect(url).toBe("/api/web/servers/validate");
          if (dispatched) options.onDispatch?.();
          throw typed ? new TypeError(message) : new Error(message);
        },
      );
      const config = { url: "https://private.example/mcp" };
      const name = "private-server";
      const options = {
        projectId: "private-project",
        serverName: name,
        ...(queued ? {} : { queueSignal: new AbortController().signal }),
      };
      const tracker = createConnectOutcomeTracker(() => 0);
      tracker.observe({
        type: flow === "connect" ? "CONNECT_REQUEST" : "RECONNECT_REQUEST",
        config,
        name,
      });
      const result = flow === "connect"
        ? await testConnection(config, "server-id", options)
        : await reconnectServer("server-id", config, options);
      expect(result).toMatchObject({ success: false, error: message });
      tracker.observe({
        type: "CONNECT_FAILURE",
        name,
        error: message,
        normalized: result.normalized,
      });
      const step = dispatched ? "connect" : "setup";
      draw.saw(step);
      expect(track).toHaveBeenLastCalledWith("server_connect_outcome", {
        outcome: "failure",
        flow,
        hosted: true,
        transport: "http",
        duration_ms: 0,
        failure_step: step,
        error_type: typed ? "type_error" : "error",
        error_slug: "internal/unknown",
      });
    },
    { everyCase: true, maxCases: 16, maxMs: 100 },
  );
  expect(saw).toEqual({ setup: 8, connect: 8 });
});

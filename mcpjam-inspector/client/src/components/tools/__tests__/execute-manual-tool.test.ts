import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, expect, it, vi } from "vitest";
import { rebuildStrictPostHogEvent } from "@/shared/strict-posthog";
import { executeToolApi } from "@/lib/apis/mcp-tools-api";
import { setApiContext } from "@/lib/apis/web/context";
import { CLIENT_CONFIG_SYNC_PENDING_ERROR_MESSAGE } from "@/lib/client-config";
import { HOSTED_MRTR_VERSION } from "@/shared/mrtr-continuation";
import { useHostedMrtrStore } from "@/stores/hosted-mrtr-store";
import { executeTrackedTool } from "@/lib/execute-tracked-tool";

const { mode, track, authorize } = vi.hoisted(() => ({
  mode: { hosted: true },
  track: vi.fn(),
  authorize: vi.fn(async (): Promise<string | null> => null),
}));
vi.mock("@/lib/config", async (original) => ({
  ...(await original<typeof import("@/lib/config")>()),
  get HOSTED_MODE() {
    return mode.hosted;
  },
}));
vi.mock("@/lib/analytics", () => ({ track }));
vi.mock("@/lib/error-reporting", () => ({ reportPossiblyOurFailure: vi.fn() }));
vi.mock("@/lib/apis/web/api-authorization", () => ({
  getApiAuthorizationHeader: authorize,
}));
vi.mock("@/lib/local-mcp-bearer", () => ({
  localMcpAuthorizationHeader: authorize,
}));

const executeManualTool = executeTrackedTool.bind(null, "tools_tab");
const context = { projectId: "prj_1", serverIdsByName: { server: "srv_1" } };
const completed = { status: "completed", result: { content: [] } };
const start = ["tool_request_started", { location: "tools_tab" }];

afterEach(() => {
  setApiContext(null);
  useHostedMrtrStore.getState().__reset();
  vi.unstubAllGlobals();
  authorize.mockReset();
  track.mockClear();
});

it("returns the pending hosted configuration error without counting a request", async () => {
  mode.hosted = true;
  setApiContext({ ...context, clientConfigSyncPending: true });
  const post = vi.fn();
  vi.stubGlobal("fetch", post);
  expect(await executeManualTool("server", "tool", {})).toEqual({
    error: CLIENT_CONFIG_SYNC_PENDING_ERROR_MESSAGE,
  });
  expect(post).not.toHaveBeenCalled();
  expect(track).not.toHaveBeenCalled();
});

it("counts only dispatched manual calls, including a rejected fetch", async () => {
  const { saw } = await checkProperty(
    async (draw) => {
      mode.hosted = draw.pick([false, true]);
      const step = draw.pick(["serialize", "authorize", "send", "complete"]);
      const manual = draw.pick([false, true]);
      setApiContext(context);
      track.mockClear();
      if (step === "authorize") {
        authorize.mockRejectedValueOnce(new Error(step));
      }
      const post = vi.fn(async () => {
        if (step === "send") throw new Error(step);
        return Response.json(completed);
      });
      vi.stubGlobal("fetch", post);
      const run = manual ? executeManualTool : executeToolApi;
      const result = run(
        "server",
        "tool",
        step === "serialize" ? { n: 1n } : {},
      );
      if (step === "complete") await expect(result).resolves.toEqual(completed);
      else if (mode.hosted)
        await expect(result).resolves.toHaveProperty("error");
      else await expect(result).rejects.toThrow();
      const sent = step === "send" || step === "complete";
      expect(post).toHaveBeenCalledTimes(sent ? 1 : 0);
      if (!sent || !manual) {
        draw.saw(sent ? "other" : "refused");
        expect(track).not.toHaveBeenCalled();
        return;
      }
      draw.saw(step);
      expect(track.mock.calls).toEqual([
        start,
        [
          "tool_request_outcome",
          {
            location: "tools_tab",
            outcome: step === "complete" ? "finished" : "failed",
            reason:
              step === "complete"
                ? "none"
                : mode.hosted
                  ? "request_error"
                  : "exception",
            duration_ms: expect.any(Number),
          },
        ],
      ]);
      expect(track.mock.invocationCallOrder[0]).toBeLessThan(
        post.mock.invocationCallOrder[0],
      );
    },
    { everyCase: true, maxCases: 16 },
  );
  expect(saw).toMatchObject({ refused: 8, other: 4, send: 2, complete: 2 });
});

it("keeps a single start through a hosted retry and MRTR resume", async () => {
  mode.hosted = true;
  setApiContext(context);
  const post = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { code: "RATE_LIMITED" },
        {
          status: 429,
          headers: { "Retry-After": "0" },
        },
      ),
    )
    .mockResolvedValueOnce(
      Response.json({
        status: "input_required",
        continuationId: "round",
        serverId: "srv_1",
        version: HOSTED_MRTR_VERSION,
        negotiatedEra: "2026-07-28",
        round: 0,
        inputRequests: [{ key: "confirm" }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        outcome: "completed",
        result: completed.result,
      }),
    );
  vi.stubGlobal("fetch", post);
  const reply = executeManualTool("server", "tool", {});
  await vi.waitFor(() =>
    expect(useHostedMrtrStore.getState().rounds).toHaveLength(1),
  );
  expect(track.mock.calls).toEqual([start]);
  await useHostedMrtrStore
    .getState()
    .submit("round:0", { confirm: { action: "accept", content: {} } });
  expect(await reply).toEqual(completed);
  expect(post.mock.calls.map(([path]) => path)).toEqual([
    "/api/web/tools/execute",
    "/api/web/tools/execute",
    "/api/web/mrtr/resume",
  ]);
  expect(track.mock.calls).toEqual([
    start,
    ["tool_request_outcome", expect.objectContaining({ outcome: "finished" })],
  ]);
});

it("separates user withdrawal from terminal MRTR failures without changing the reply", async () => {
  mode.hosted = true;
  setApiContext(context);
  const { saw } = await checkProperty(
    async (draw) => {
      track.mockClear();
      const source = draw.pick(["tools_tab", "command"] as const);
      const origin = source === "tools_tab"
        ? { location: "tools_tab" }
        : { location: "ui_playground", invocation: source };
      const end = draw.pick([
        "withdraw",
        "cancelled",
        "failed",
        "expired",
        "indeterminate",
      ]);
      const post = vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            status: "input_required",
            continuationId: "private",
            serverId: "srv_1",
            version: HOSTED_MRTR_VERSION,
            negotiatedEra: "2026-07-28",
            round: 0,
            inputRequests: [{ key: "confirm" }],
          }),
        )
        .mockResolvedValueOnce(
          Response.json({ ok: true, outcome: end, reason: "private" }),
        );
      vi.stubGlobal("fetch", post);
      const reply = executeTrackedTool(source, "server", "tool", {});
      await vi.waitFor(() =>
        expect(useHostedMrtrStore.getState().rounds).toHaveLength(1),
      );
      const store = useHostedMrtrStore.getState();
      if (end === "withdraw") await store.cancel("private:0");
      else
        await store.submit("private:0", {
          confirm: { action: "accept", content: {} },
        });
      expect(await reply).toEqual({
        error:
          end === "withdraw"
            ? "The operation was cancelled before it completed."
            : "private",
      });
      const stopped = end === "withdraw" || end === "cancelled";
      draw.saw(stopped ? "stopped" : "failed");
      const [event, fields] = track.mock.calls[1];
      expect(
        rebuildStrictPostHogEvent({
          event,
          properties: { ...fields, platform: "mac" },
        })?.properties,
      ).toMatchObject(fields);
      expect(track.mock.calls).toEqual([
        ["tool_request_started", origin],
        [
          "tool_request_outcome",
          {
            ...origin,
            duration_ms: expect.any(Number),
            outcome: stopped ? "stopped" : "failed",
            reason: stopped ? "cancelled" : "request_error",
          },
        ],
      ]);
    },
    { everyCase: true, maxCases: 10, maxMs: 3000 },
  );
  expect(saw).toMatchObject({ stopped: 4, failed: 6 });
});

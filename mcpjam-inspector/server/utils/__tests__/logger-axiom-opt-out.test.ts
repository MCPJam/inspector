import { checkProperty } from "@mcpjam/testing/property";
import { afterEach, expect, it, vi } from "vitest";
import { logger } from "../logger.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("rechecks consent on Axiom's batch timer and each transport retry", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  // Exercise the real SDK's scheduling and retries, with no async gzip work
  // outside the fake clock. Only the final HTTP boundary is intercepted.
  vi.stubGlobal("CompressionStream", undefined);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("ENVIRONMENT", "test");
  vi.stubEnv("AXIOM_TOKEN", "fixture-only");
  vi.stubEnv("AXIOM_CLEAN_DATASET", "fixture");
  const send = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", send);
  // The Axiom SDK's default onError sink, captured at client construction.
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const { cases, saw } = await checkProperty(
    async (draw) => {
      const setting = draw.pick(["MCPJAM_TELEMETRY_DISABLED", "DO_NOT_TRACK"]);
      const flip = draw.pick(["1", "true", "0"]);
      const retry = draw.pick([false, true]);
      const enabled = flip === "0";
      const refused = enabled && draw.pick([false, true]);
      vi.stubEnv("DO_NOT_TRACK", "");
      vi.stubEnv("MCPJAM_TELEMETRY_DISABLED", "");
      errors.mockClear();
      send
        .mockReset()
        .mockImplementation(async () =>
          Response.json({ ingested: 1, failed: 0 }),
        );
      if (retry)
        send.mockResolvedValueOnce(new Response(null, { status: 503 }));
      if (refused)
        send.mockResolvedValueOnce(
          new Response("fixture refusal", { status: 403 }),
        );
      logger.info("fixture");
      if (retry) await vi.advanceTimersByTimeAsync(1000);
      expect(send).toHaveBeenCalledTimes(Number(retry));
      vi.stubEnv(setting, flip);
      await vi.advanceTimersByTimeAsync(2500);
      const beforeRecovery = send.mock.calls.length;
      // Re-enabling cannot revive a discarded batch. A new log still ships.
      vi.stubEnv(setting, "");
      await logger.flush();
      expect(beforeRecovery).toBe(Number(retry) + Number(enabled));
      expect(send).toHaveBeenCalledTimes(beforeRecovery);
      expect(errors).toHaveBeenCalledTimes(Number(!enabled || refused));
      if (!enabled || refused)
        expect(errors).toHaveBeenCalledWith(
          expect.objectContaining({
            status: 403,
            message: expect.stringContaining(
              refused
                ? "fixture refusal"
                : "suppressed by local telemetry settings",
            ),
          }),
        );
      logger.info("recovered");
      await logger.flush();
      expect(send).toHaveBeenCalledTimes(beforeRecovery + 1);
      for (const [url, init] of send.mock.calls) {
        expect(new URL(String(url)).hostname).toBe("api.axiom.co");
        expect(init?.method).toBe("POST");
        expect(String(init?.body).split("\n")).toHaveLength(1);
      }
      draw.saw(refused ? "refused" : enabled ? "delivered" : "suppressed");
      draw.saw(retry ? "retry" : "timer");
    },
    { everyCase: true, maxCases: 16, maxMs: 1000 },
  );
  expect(cases).toBe(16);
  expect(saw).toEqual({
    delivered: 4,
    refused: 4,
    suppressed: 8,
    timer: 8,
    retry: 8,
  });
});

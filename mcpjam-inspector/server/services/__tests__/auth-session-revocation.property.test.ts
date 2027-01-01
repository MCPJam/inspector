import { afterEach, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";

const { error } = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("../../utils/logger.js", () => ({
  logger: { info: () => {}, warn: () => {}, error, debug: () => {} },
}));

import {
  pendingSessionRevocationRetryCount,
  resetSessionRevocationRetriesForTests,
  revokeSessionWithAcknowledgment,
  SESSION_REVOCATION_RETRY_DELAYS_MS,
} from "../auth-session-revocation.js";
import {
  RevokedSessionCache,
  setRevokedSessionCacheForTests,
} from "../revoked-session-cache.js";

afterEach(() => {
  resetSessionRevocationRetriesForTests();
  setRevokedSessionCacheForTests(undefined);
  vi.useRealTimers();
});

const RETRIES_LAST = SESSION_REVOCATION_RETRY_DELAYS_MS.reduce((a, b) => a + b);
const SLOW = 5_000; // Too slow for a person waiting, fast enough for a retry.
const LONG = 3_600_000;

/**
 * Two sessions sign out, some more than once, while the backend is down, slow
 * or has nothing to revoke. Then it either recovers or stays down.
 */
it("keeps asking until a sign-out is recorded, and never says so early", async () => {
  vi.useFakeTimers();
  const report = await checkProperty(
    async (draw) => {
      resetSessionRevocationRetriesForTests();
      error.mockReset();
      const cache = new RevokedSessionCache({
        fetchPage: async () => ({
          sessions: [],
          cursor: null,
          isDone: true,
          watermark: 0,
        }),
      });
      setRevokedSessionCacheForTests(cache);

      let backend: "down" | "silent" | "nothing" | "records" = "down";
      let slow = false;
      let waiting = false; // A person is waiting for this very call.
      let calls = 0;
      const recorded = new Set<string>();
      const recordedAt = new Map<string, number>();
      const nothingFor = new Set<string>();
      const revoke = async (_url: string, token: string) => {
        calls++;
        const heard = !(waiting && slow);
        const answer = backend;
        if (slow) await new Promise((done) => setTimeout(done, SLOW));
        if (answer === "down") throw new Error("unavailable");
        if (answer === "silent") return new Promise(() => {});
        if (answer === "records") {
          recorded.add(token);
          recordedAt.set(token.split("#")[0]!, Date.now());
        }
        if (answer === "nothing" && heard) nothingFor.add(token);
        return { revoked: answer === "records", reason: "no_session" };
      };

      const last = new Map<string, { token: string; at: number }>();
      let copies = 0;
      for (let left = draw.choice(12); left >= 0; left--) {
        const next = draw.pick(["sign out", "wait", "backend"] as const);
        if (next === "backend") {
          backend = draw.pick(["down", "silent", "nothing", "records"]);
          slow = draw.choice(1) === 1;
          draw.note(`backend: ${backend}${slow ? ", slow" : ""}`);
        } else if (next === "wait") {
          const ms = draw.pick([1_000, 6_000, 60_000, RETRIES_LAST]);
          draw.note(`wait ${ms}`);
          await vi.advanceTimersByTimeAsync(ms);
        } else {
          const session = draw.pick(["A", "B"]);
          const token = `${session}#${++copies}`;
          draw.note(`sign out with ${token}`);
          const at = Date.now();
          waiting = true;
          const signOut = revokeSessionWithAcknowledgment(token, {
            convexUrl: "https://backend.example",
            revoke,
            verifiedSid: session,
          });
          waiting = false;
          if (!cache.isRevoked(session)) return "is refused here at once";
          await vi.advanceTimersByTimeAsync(3_000);
          const result = await signOut;
          if (result.revoked !== recorded.has(token)) {
            return "says revoked exactly when it is recorded";
          }
          const waited = slow || backend === "silent";
          const why = { down: "failed", nothing: "no_session" };
          const reason = waited
            ? "timeout"
            : backend in why && Reflect.get(why, backend);
          if (!result.revoked && result.reason !== reason) return "says why";
          const trying = "status" in result ? result.status : undefined;
          const shouldTry = !result.revoked && reason !== "no_session";
          if (trying !== (shouldTry ? "pending" : undefined)) {
            return "says whether it is still trying";
          }
          last.delete(session);
          if ("status" in result) {
            last.set(session, { token, at });
          }
        }
      }

      const recovers = draw.choice(1) === 0;
      backend = recovers ? "records" : "down";
      slow = false;
      draw.note(recovers ? "the backend recovers" : "the backend stays down");
      const inTime = [...last].filter(
        ([, { at }]) => Date.now() - at < RETRIES_LAST,
      );
      await vi.advanceTimersByTimeAsync(LONG);
      if (pendingSessionRevocationRetryCount() !== 0) return "ends";
      const before = calls;
      await vi.advanceTimersByTimeAsync(LONG);
      if (calls !== before) return "stops asking once it ended";
      for (const [session, { token, at }] of inTime) {
        if ((recordedAt.get(session) ?? 0) >= at || nothingFor.has(token))
          continue;
        if (recovers) return "is recorded once the backend is back";
        draw.saw("gave up");
        if (error.mock.calls.length === 0) return "says when it gives up";
      }
      if (recovers && inTime.length) draw.saw("recovered");
      return undefined;
    },
    { runs: 3_000, seed: 20261237 },
  );
  expect(report.saw.recovered).toBeGreaterThan(300);
  expect(report.saw["gave up"]).toBeGreaterThan(300);
});

/**
 * A refusal that says how long to wait is right: not too short, not too long.
 * Drives the real limits on adding a server, opening a connection link and
 * checking on one, with their clean-up timers on a fake clock.
 */
import { afterAll, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { checkProperty } from "@mcpjam/testing/property";

vi.mock("../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config.js")>()),
  HOSTED_MODE: true,
}));

// The clean-up timers start on import, so the fake clock comes first.
vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
const derive = await import("../registry-derive-rate-limit.js");
const claim = await import("../server-connection-claim-rate-limit.js");
const poll = await import("../server-connection-poll-rate-limit.js");
afterAll(() => void vi.useRealTimers());

const MINUTE = 60_000;
const LIMITS = {
  "adding a server": {
    method: "POST",
    allowance: derive.REGISTRY_DERIVE_RATE_LIMIT,
    middleware: derive.registryDeriveRateLimitMiddleware,
    reset: derive.resetRegistryDeriveRateLimitForTests,
  },
  "opening a connection link": {
    method: "POST",
    allowance: claim.SERVER_CONNECTION_CLAIM_RATE_LIMIT,
    middleware: claim.serverConnectionClaimRateLimitMiddleware,
    reset: claim.resetServerConnectionClaimRateLimitForTests,
  },
  "checking on a connection": {
    method: "GET",
    allowance: poll.SERVER_CONNECTION_ADDRESS_POLL_RATE_LIMIT,
    middleware: poll.serverConnectionPollRateLimitMiddleware,
    reset: poll.resetServerConnectionPollRateLimitForTests,
  },
};
type Name = keyof typeof LIMITS;
const NAMES = Object.keys(LIMITS) as Name[];

/** How many addresses each limit keeps track of. */
const ADDRESSES = 10_000;

/** Whether the time in a refusal is long enough, for a person who waits it. */
const checkWait = (name: Name, reason: "own allowance" | "too many people") =>
  checkProperty(
    async (draw) => {
      const { method, allowance, middleware, reset } = LIMITS[name];
      reset();
      const app = new Hono().use(middleware).all("/", (c) => c.text("ok"));
      const send = (address: string) =>
        app.request("/", { method, headers: { "x-real-ip": address } });

      const ownAllowance = reason === "own allowance";
      const earlier = ownAllowance ? allowance : ADDRESSES;
      for (let i = 0; i < earlier; i++)
        await send(ownAllowance ? "the person" : `someone ${i}`);
      const later = draw.pick([0, 0.5, 0.9]) * MINUTE;
      vi.advanceTimersByTime(later);
      const refusal = await send("the person");
      if (refusal.status !== 429) return "the limit is reached";

      const wait = refusal.headers.get("retry-after");
      draw.note(`refused after ${later / 1000} s, told to wait ${wait} s`);
      // Giving no time is honest too.
      if (wait === null) return;
      draw.saw("told a time");
      vi.advanceTimersByTime((Number(wait) - 1) * 1000);
      if ((await send("the person")).status !== 429)
        return "nobody is told to wait longer than needed";
      vi.advanceTimersByTime(1000);
      if ((await send("the person")).status !== 200)
        return "after the time given, the person gets through";
    },
    { everyCase: true, maxCases: 10 },
  );

it.each(NAMES)(
  "gives the right time to someone past their allowance: %s",
  async (name) => {
    const report = await checkWait(name, "own allowance");
    expect(report.saw["told a time"]).toBe(report.cases);
  },
);

// Expected failures until the fixes land (PP-447). Remove `.fails` with them.
it.fails.each(NAMES)(
  "promises no wrong time when too many people are asking: %s",
  async (name) => {
    await checkWait(name, "too many people");
  },
  30_000,
);

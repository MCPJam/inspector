/**
 * MCPJam runs a limited number of WebMCP browsers and refuses the next one.
 * A browser closes by itself once nobody has used or watched it for a while.
 * One on the person's own computer also closes at a fixed age: whether that
 * should happen while it is in use is still to be decided (PP-447).
 */
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";
import {
  startWebMcpSession,
  WebMcpSessionCapacityError,
  WebMcpSessionRegistry,
  WebMcpSessionUnavailableError,
} from "../session-registry";
import { FakeBrowserSession } from "./fake-provider";

/**
 * People open and close browsers in any order, some here and some on their
 * own machines, while launching and closing take their time.
 */
const IDLE = 10_000;
const LIFETIME = 25_000;
const LIMITS = { local: 2, hosted: 3 };
type Kind = keyof typeof LIMITS;

afterEach(() => vi.useRealTimers());

const CRASH = new Error("the browser did not start");

class Browser {
  id?: string;
  readonly launch = deferred<void>();
  readonly exit = deferred<void>();
  running = true;
  /** Closed by a person, or already seen to be reaped. */
  done = false;
  usedAt = 0;
  constructor(
    readonly kind: Kind,
    readonly openedAt: number,
  ) {}
  forgotten(now: number) {
    return (
      now - this.usedAt >= IDLE ||
      (this.kind === "local" && now - this.openedAt >= LIFETIME)
    );
  }
}

it("never runs more browsers than allowed, and reaps only the forgotten", async () => {
  const report = await checkProperty(
    async (draw) => {
      let now = 1_000;
      let broken: string | undefined;
      let shutDown = false;
      const browsers: Browser[] = [];
      const registry = new WebMcpSessionRegistry({
        maxSessions: LIMITS.local,
        maxHostedSessions: LIMITS.hosted,
        idleTimeoutMs: IDLE,
        maxLifetimeMs: LIFETIME,
        sweepIntervalMs: 0,
        now: () => now,
      });
      const running = (kind: Kind) =>
        browsers.filter((one) => one.kind === kind && one.running).length;
      const listed = () => browsers.filter((one) => one.id && !one.done);

      async function start(kind: Kind) {
        const browser = new Browser(kind, now);
        const full = running(kind) >= LIMITS[kind];
        const starting = startWebMcpSession({
          url: "https://a.test/",
          registry,
          provider: {
            createSession: async ({ callbacks, url }) => {
              browsers.push(browser);
              if (full) broken = "never runs more than allowed";
              await browser.launch.promise;
              return new FakeBrowserSession(callbacks, url, browser.exit);
            },
          },
          ...(kind === "hosted"
            ? { sessionId: `hosted:p:${browsers.length}`, ownerId: "me" }
            : {}),
        });
        try {
          const session = await starting;
          browser.id = session.sessionId;
          browser.usedAt = now;
          draw.note(`a ${kind} browser opens`);
        } catch (error) {
          draw.note(`a ${kind} browser does not open: ${error}`);
          if (error instanceof WebMcpSessionCapacityError) {
            draw.saw("full");
            if (!full) broken = "refuses only when full";
          } else if (error instanceof WebMcpSessionUnavailableError) {
            if (!shutDown) broken = "refuses only once it shuts down";
          } else if (error !== CRASH) throw error;
        }
      }

      for (let left = draw.choice(30); left >= 0; left--) {
        const next = draw.pick([
          "start",
          "start",
          "launched",
          "launched",
          "wait",
          "sweep",
          "use",
          "exited",
          "close",
          "crash",
          "shut down",
        ] as const);
        const launching = browsers.find((one) => one.running && !one.id);
        const open = listed();
        if (next === "start") void start(draw.pick(["local", "hosted"]));
        else if (next === "wait") {
          now += draw.pick([4_000, IDLE - 1, IDLE]);
          draw.note(`it is ${now}`);
        } else if (next === "sweep") {
          draw.note("sweep");
          registry.sweepExpired();
          if (
            open.some((one) => one.forgotten(now) && registry.peek(one.id!))
          ) {
            return "a forgotten browser is reaped";
          }
        } else if (next === "launched") launching?.launch.resolve();
        else if (next === "crash" && launching) {
          launching.launch.reject(CRASH);
          launching.running = false;
        } else if (next === "shut down" && draw.choice(3) === 3) {
          draw.note("shut down");
          shutDown = true;
          void registry.disposeAll({ permanent: true });
          for (const one of open) one.done = true;
        } else if (open.length) {
          const one = draw.pick(open);
          if (next === "use") {
            registry.describe(one.id!);
            one.usedAt = now;
          } else if (next === "close") {
            draw.note(`close a ${one.kind} browser`);
            void registry.close(one.id!);
            one.done = true;
          }
        }
        if (next === "exited") {
          const leaving = browsers.find((one) => one.done && one.running);
          if (leaving) {
            leaving.exit.resolve();
            await nextTurn();
            leaving.running = false;
          }
        }
        await nextTurn();
        for (const one of listed()) {
          if (registry.peek(one.id!)) continue;
          if (!one.forgotten(now) && !shutDown) {
            return "a browser in use stays open";
          }
          draw.saw("reaped");
          one.done = true;
        }
        if (broken) return broken;
      }

      // Everyone goes home: no slot is lost, whatever happened on the way.
      for (const one of browsers) {
        one.launch.resolve();
        one.exit.resolve();
      }
      await nextTurn();
      now += LIFETIME;
      registry.sweepExpired();
      await nextTurn();
      if (registry.size() > 0) return "an empty office has no browsers";
      if (shutDown) return broken;
      for (const kind of ["local", "hosted"] as const) {
        for (let slot = LIMITS[kind]; slot > 0; slot--) {
          registry.reserve(kind === "hosted" ? "hosted:p:c" : undefined);
        }
      }
      return broken;
    },
    { runs: 3_000, seed: 20261236 },
  );
  expect(report.saw.full).toBeGreaterThan(100);
  expect(report.saw.reaped).toBeGreaterThan(100);
});

it("closes a browser nobody uses or watches, on its own", async () => {
  vi.useFakeTimers();
  const SWEEP = 1_000;
  const report = await checkProperty(
    async (draw) => {
      const registry = new WebMcpSessionRegistry({
        idleTimeoutMs: IDLE,
        sweepIntervalMs: SWEEP,
      });
      const { sessionId } = await startWebMcpSession({
        url: "https://a.test/",
        registry,
        provider: {
          createSession: async ({ callbacks, url }) =>
            new FakeBrowserSession(callbacks, url),
        },
      });
      let usedAt = Date.now();
      const viewers: Array<() => void> = [];
      for (let left = draw.choice(12); left >= 0; left--) {
        const runtime = registry.peek(sessionId);
        if (!runtime) break;
        const next = draw.pick(["wait", "keepalive", "watch", "leave", "use"]);
        draw.note(`${next}, ${viewers.length} watching`);
        if (next === "wait") {
          await vi.advanceTimersByTimeAsync(draw.pick([IDLE / 2, IDLE]));
        } else if (next === "keepalive") {
          registry.touchWatchedSessions();
          if (viewers.length) usedAt = Date.now();
        } else if (next === "watch") {
          viewers.push(registry.subscribe(sessionId, () => {}));
          usedAt = Date.now();
        } else if (next === "leave") {
          const leave = viewers.pop();
          leave?.();
          leave?.(); // A stream can end twice.
        } else {
          registry.touch(runtime);
          usedAt = Date.now();
        }
        const open = registry.peek(sessionId) !== undefined;
        const idle = Date.now() - usedAt;
        const watched = viewers.length > 0;
        if (open && registry.hasSubscribers(sessionId) !== watched) {
          return "knows whether anyone is watching";
        }
        if (!open && idle < IDLE) return "one in use stays open";
        if (open && idle > IDLE + SWEEP) return "a forgotten one closes";
        if (!open) draw.saw("closed");
      }
      await registry.disposeAll();
      if (vi.getTimerCount() !== 0) return "with none left, nothing ticks";
    },
    { runs: 2_000, seed: 20261238 },
  );
  expect(report.saw.closed).toBeGreaterThan(100);
});

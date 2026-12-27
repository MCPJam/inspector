/**
 * A server has one sign-in at a time: a second would overwrite what the first
 * stored, and approving the first would then fail. Random visits, with a second
 * browser tab, are checked against a plain list of who holds what.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import {
  abandonSignIns,
  cancelAndRetrySignIn,
  cancelSignIn,
  finishSignIn,
  getPendingSignIn,
  registerSignInProject,
  resetSignInsForTests,
  showSignInDialog,
  withSignIn,
  type SignInClaim,
  type SignInPhase,
} from "../sign-in-claims";
import { isCanceledSignIn } from "../canceled-sign-ins";

vi.mock("@/lib/apis/web/context", () => ({
  tryResolveProjectServer: () => null,
}));

const TEN_MINUTES = 10 * 60 * 1000;
const STORE = "mcp-active-sign-ins";
/** Same `key`, same server: the last two are one server that was renamed. */
const SERVERS = [
  { key: "mail", ref: { serverName: "mail", projectId: "p1" } },
  { key: "id 1", ref: { serverName: "cal", projectId: "p1", serverId: "s1" } },
  { key: "id 1", ref: { serverName: "c2", projectId: "p1", serverId: "s1" } },
] as const;
type Server = (typeof SERVERS)[number];

interface Held {
  key: string;
  state: string;
  phase: SignInPhase;
  keeps: boolean;
  restarted: boolean;
  /** Held by the other tab. */
  other: boolean;
  /** Its flow has issued the state. */
  issued: boolean;
  /** When other tabs stop believing the stored claim. */
  until: number;
  /** Lets a flow that is still running carry on to the browser. */
  carryOn?: () => void;
  handle?: SignInClaim;
  /** Another tab's claim: this tab was refused, so it knows how to restart. */
  refusedHere?: boolean;
}

const flush = async () => {
  for (let turn = 0; turn < 6; turn++) await Promise.resolve();
};

class World {
  held: Held[] = [];
  /** Expired here: canceled as soon as something replaces them. */
  lapsed: Held[] = [];
  /** Every flow that ran, so one that lost its server can carry on. */
  readonly ran = new Set<Held>();
  readonly states: string[] = [];
  readonly canceled = new Set<string>();
  readonly log: string[] = [];
  readonly expectedLog: string[] = [];
  private count = 0;

  find(server: Server): Held | undefined {
    return this.held.find((claim) => claim.key === server.key);
  }

  drop(claim: Held, { cancel = false } = {}): void {
    this.held = this.held.filter((other) => other !== claim);
    if (!cancel) return;
    if (claim.issued) this.canceled.add(claim.state);
    if (!claim.other && claim.phase !== "connecting") {
      this.expectedLog.push(`cleared ${claim.state}`);
    }
  }

  newClaim(server: Server, phase: SignInPhase, extra: Partial<Held>): Held {
    for (const old of this.lapsed.filter((item) => item.key === server.key)) {
      this.canceled.add(old.state);
    }
    this.lapsed = this.lapsed.filter((item) => item.key !== server.key);
    const claim = {
      key: server.key,
      state: `s${++this.count}`,
      phase,
      keeps: false,
      restarted: false,
      other: false,
      issued: false,
      until: Date.now() + TEN_MINUTES,
      ...extra,
    };
    this.states.push(claim.state);
    this.held.push(claim);
    return claim;
  }

  /** Starts a sign-in here. Returns the rule it broke, if any. */
  start(
    server: Server,
    stopsAt: "browser" | "connecting" | "opening" | "fails",
    options: Partial<
      Record<"replacesConnect" | "keeps" | "restarted", boolean>
    > = {},
  ): string | undefined {
    const holder = this.find(server);
    const allowed =
      !holder ||
      (options.replacesConnect &&
        !holder.other &&
        holder.phase === "connecting");
    if (holder && allowed) this.drop(holder, { cancel: true });
    if (holder?.other) holder.refusedHere = true;
    const claim = allowed
      ? this.newClaim(server, "connecting", {
          keeps: options.keeps ?? false,
          restarted: options.restarted ?? false,
        })
      : undefined;
    const gate = new Promise<void>((resolve) => {
      if (claim) claim.carryOn = resolve;
    });
    let [ran, refused] = [false, false];
    const name = claim?.state ?? "refused";
    void withSignIn<void>(
      {
        ...server.ref,
        replacesConnect: options.replacesConnect,
        keepsConnection: options.keeps,
        restart: () => {
          this.log.push(`restarted ${server.key}`);
          const broke = this.start(server, "browser", { restarted: true });
          if (broke) this.log.push(broke);
        },
        onAbandoned: (reason) => this.log.push(`${name} ${reason}`),
      },
      () => void (refused = true),
      async (handle) => {
        ran = true;
        if (claim) claim.handle = handle;
        if (stopsAt === "connecting") await gate;
        handle.control.onStart?.((state) => this.log.push(`cleared ${state}`));
        handle.control.onAuthorizationState?.(name);
        if (stopsAt === "opening") await gate;
        if (stopsAt === "fails") throw new Error("no browser");
        handle.control.onBrowserOpened?.();
      },
    ).catch(() => undefined);
    if (ran !== Boolean(allowed)) return "a held server refuses, unrun";
    if (refused === ran) return "the caller is told";
    if (!claim) return;
    if (stopsAt === "fails") this.drop(claim);
    else claim.phase = stopsAt;
    claim.issued = stopsAt !== "connecting";
  }

  /** Runs what a retry should run, against the model. */
  retry(server: Server): void {
    const holder = this.find(server);
    const waiting =
      holder?.phase === "browser" ||
      (holder?.other && holder.phase === "opening");
    const restarts = waiting && (!holder.other || holder.refusedHere);
    if (waiting) this.drop(holder, { cancel: true });
    // Its restart starts again under the name it was asked for first.
    if (restarts) this.expectedLog.push(`restarted ${server.key}`);
    cancelAndRetrySignIn(server.ref);
  }

  otherTab(server: Server, phase: "opening" | "browser" | "finishing"): void {
    const claim = this.newClaim(server, phase, { other: true, issued: true });
    // The other tab does not know what expired here.
    const stored = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    stored.push({
      serverId: null,
      ...server.ref,
      claimId: claim.state,
      tabId: "other",
      phase,
      keepsConnection: false,
      state: claim.state,
      startedAt: Date.now(),
      expiresAt: claim.until,
    });
    this.tellOtherTabs(stored);
  }

  tellOtherTabs(stored: { claimId: string }[]): void {
    localStorage.setItem(STORE, JSON.stringify(stored));
    // A flow stuck for ten minutes lost its place, and learns so now.
    this.held = this.held.filter(
      (claim) => claim.phase === "connecting" || claim.until > Date.now(),
    );
    window.dispatchEvent(new StorageEvent("storage", { key: STORE }));
  }

  check(): string | undefined {
    for (const server of SERVERS) {
      const claim = this.find(server);
      const seen = getPendingSignIn(server.ref);
      const expected = claim && {
        phase: claim.phase,
        keepsConnection: claim.keeps,
        restarted: claim.restarted,
        fromAnotherTab: claim.other,
      };
      if (JSON.stringify(seen) !== JSON.stringify(expected)) {
        return "a server is held by exactly one sign-in";
      }
      const shown = claim?.other
        ? claim.refusedHere && claim.phase !== "finishing"
        : claim?.phase === "browser";
      if (showSignInDialog(server.ref) !== Boolean(shown)) {
        return "its dialog comes back while someone can still answer";
      }
      if (
        claim?.handle &&
        !claim.handle.isCurrent() &&
        claim.until > Date.now()
      ) {
        return "the holder may continue";
      }
    }
    for (const state of this.states) {
      if (isCanceledSignIn(state) !== this.canceled.has(state)) {
        return "only an answer to a replaced sign-in is rejected";
      }
    }
    const stored: { state: string; expiresAt: number }[] = JSON.parse(
      localStorage.getItem(STORE) ?? "[]",
    );
    const visible = stored
      .filter((item) => item.expiresAt > Date.now())
      .map((item) => item.state);
    const expected = this.held
      .filter(
        (claim) => claim.phase !== "connecting" && claim.until > Date.now(),
      )
      .map((claim) => claim.state);
    if (visible.sort().join() !== expected.sort().join()) {
      return "other tabs see every sign-in that reached the browser step";
    }
    if ([...this.log].sort().join() !== [...this.expectedLog].sort().join()) {
      return "each restart, clean-up and goodbye happens once";
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  resetSignInsForTests();
  localStorage.clear();
  vi.useRealTimers();
});

const STEPS = [
  "start",
  "carry on",
  "finish",
  "cancel",
  "retry",
  "back",
  "expire",
  "other tab starts",
  "other tab ends",
] as const;

async function take(world: World, draw: Draw): Promise<string | undefined> {
  const step = draw.pick(["start", "start", ...STEPS] as const);
  // Mostly servers that are held, where the interesting answers are.
  const busy = SERVERS.filter((item) => world.find(item));
  const server = draw.pick([...busy, ...busy, ...SERVERS]);
  const holder = world.find(server);
  let broke: string | undefined;
  if (step === "start") {
    broke = world.start(
      server,
      draw.pick(["browser", "connecting", "opening", "fails"] as const),
      {
        replacesConnect: draw.pick([false, true]),
        keeps: draw.pick([false, true]),
      },
    );
  } else if (step === "carry on") {
    // Also for a flow that lost its server while it was running.
    const running = [...world.ran].filter((claim) => claim.carryOn);
    if (running.length === 0) return;
    const claim = draw.pick(running);
    if (claim.phase !== "connecting" && claim.phase !== "opening") return;
    claim.carryOn?.();
    claim.carryOn = undefined;
    if (world.held.includes(claim)) {
      claim.phase = "browser";
      claim.issued = true;
      claim.until = Date.now() + TEN_MINUTES;
    } else draw.saw("a lost flow carried on");
  } else if (step === "finish") {
    if (!holder?.issued || holder.phase === "finishing") {
      finishSignIn("unknown")();
    } else {
      const release = finishSignIn(
        holder.state,
        draw.pick([undefined, server.ref]),
      );
      const taken = getPendingSignIn(server.ref);
      if (!holder.other && taken?.phase !== "finishing") {
        return "a server is held until its answer is exchanged";
      }
      release();
      world.drop(holder);
    }
  } else if (step === "cancel") {
    const includeCredentials = draw.pick([false, true]);
    const keep = draw.pick([undefined, holder?.handle]);
    cancelSignIn(server.ref, { includeCredentials, keep });
    if (holder && !keep && (!holder.keeps || includeCredentials)) {
      world.drop(holder, { cancel: true });
    }
  } else if (step === "retry") {
    world.retry(server);
  } else if (step === "back") {
    for (const claim of world.held.filter(
      (c) => !c.other && c.phase === "browser",
    )) {
      world.expectedLog.push(`${claim.state} back`);
      world.canceled.add(claim.state);
      world.drop(claim);
    }
    abandonSignIns();
  } else if (step === "expire") {
    vi.advanceTimersByTime(TEN_MINUTES);
    for (const claim of world.held.filter((c) => c.until <= Date.now())) {
      if (claim.other) world.drop(claim);
      else if (claim.phase === "browser") {
        world.expectedLog.push(`${claim.state} expired`);
        world.drop(claim);
        // A late approval still works until something replaces it.
        world.lapsed.push(claim);
      }
    }
  } else if (step === "other tab starts") {
    if (holder || world.lapsed.some((old) => old.key === server.key)) return;
    world.otherTab(
      server,
      draw.pick(["opening", "browser", "finishing"] as const),
    );
  } else if (!holder?.other) return;
  else {
    world.drop(holder);
    const stored = JSON.parse(localStorage.getItem(STORE) ?? "[]");
    world.tellOtherTabs(
      stored.filter(
        (item: { claimId: string }) => item.claimId !== holder.state,
      ),
    );
  }
  await flush();
  for (const claim of world.held) world.ran.add(claim);
  draw.saw(step);
  draw.note(
    `${step} ${server.key} (${server.ref.serverName}): ${
      world.held
        .map((c) => `${c.state} ${c.phase}${c.other ? " elsewhere" : ""}`)
        .join(", ") || "nothing held"
    }`,
  );
  return broke ?? world.check();
}

it("never lets two sign-ins hold one server, or the wrong answer in", async () => {
  registerSignInProject(() => "p1");
  const report = await checkProperty(
    async (draw) => {
      resetSignInsForTests();
      localStorage.clear();
      vi.setSystemTime(1_000_000);
      const world = new World();
      for (let left = draw.choice(12); left >= 0; left--) {
        const broke = await take(world, draw);
        if (broke) {
          draw.note(
            `${world.log.join("; ")} vs ${world.expectedLog.join("; ")}`,
          );
          return broke;
        }
      }
    },
    { runs: 6_000, seed: 5 },
  );
  for (const step of STEPS) expect(report.saw[step], step).toBeGreaterThan(200);
  expect(report.saw["a lost flow carried on"]).toBeGreaterThan(100);
});

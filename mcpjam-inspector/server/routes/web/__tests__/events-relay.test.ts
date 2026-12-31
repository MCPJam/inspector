import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { setWebEventsDepsForTests } from "../events.js";
import { mapWebBoundaryError } from "../boundary-error.js";
import { webErrorFromRoute } from "../errors.js";
import eventsRelay, {
  RELAY_SLOT_LIMIT,
  resetRelaySlotLimitForTests,
} from "../events-relay.js";
import { randomInboxId } from "../../../services/events/inbox-id.js";

/** The hosted relay in front of a recorded inbox Worker. */

const ADMIN_TOKEN = "relay-test-admin-token-0123456789abcdef";
const SESSION = randomInboxId();
const SLOT = randomInboxId();
const NEW_SLOT = {
  logicalSubscriptionId: "sub_1",
  bindingKey: "b".repeat(64),
  idempotencyKey: "k1",
};

let user = "user_a";
let answer: () => Response;
const worker = vi.fn(async (_url: string, _init: RequestInit) => answer());
const eventsAccess = vi.fn();

const app = new Hono();
app.use("*", async (c, next) => {
  c.set("workosUserId", user);
  await next();
});
app.route("/", eventsRelay);
app.onError((error, c) => webErrorFromRoute(c, mapWebBoundaryError(error)));

function call(path: string, body?: unknown) {
  return app.request(path, {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
}

/** The inbox id and body of the last call to the Worker. */
function lastCall() {
  const [url, init] = worker.mock.lastCall!;
  return {
    url,
    init,
    inboxId: /\/admin\/i\/([^/]+)/.exec(url)![1]!,
    body: init.body ? JSON.parse(String(init.body)) : undefined,
  };
}

beforeEach(() => {
  user = "user_a";
  answer = () => Response.json({ ok: true });
  worker.mockClear();
  resetRelaySlotLimitForTests();
  eventsAccess.mockReset().mockResolvedValue({ scope: "own" });
  setWebEventsDepsForTests({ eventsAccess });
  vi.stubGlobal("fetch", worker);
  vi.stubEnv("EVENTS_INBOX_URL", "https://inbox.test");
  vi.stubEnv("EVENTS_INBOX_ADMIN_TOKEN", ADMIN_TOKEN);
  vi.stubEnv("EVENTS_INBOX_VIEWER_KEY", "v".repeat(40));
});

afterEach(() => {
  setWebEventsDepsForTests(undefined);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("who can reach an inbox", () => {
  it("keeps every person, project, session and scope apart", async () => {
    const inboxIds = [];
    for (const [who, path] of [
      ["user_a", `/feed/p1/${SESSION}`],
      ["user_b", `/feed/p1/${SESSION}`],
      ["user_a", `/feed/p2/${SESSION}`],
      ["user_a", `/feed/p1/${randomInboxId()}`],
      ["user_a", `/run/p1/${SESSION}`],
    ] as const) {
      user = who;
      expect((await call(`${path}/slots`, NEW_SLOT)).status).toBe(200);
      inboxIds.push(lastCall().inboxId);
    }
    expect(new Set(inboxIds).size).toBe(5);

    // The same person comes back to the same inbox.
    user = "user_a";
    await call(`/feed/p1/${SESSION}/slots/${SLOT}/state`);
    expect(lastCall().inboxId).toBe(inboxIds[0]);
  });

  it("answers 404 without calling the inbox when the project isn't theirs", async () => {
    eventsAccess.mockResolvedValue(null);
    const refused = await call(`/feed/p1/${SESSION}/slots`, NEW_SLOT);
    expect(refused.status).toBe(404);
    expect(worker).not.toHaveBeenCalled();
  });
});

describe("what a caller can ask for", () => {
  it("decides the slot's project, environment, dispatch and lifetime itself", async () => {
    const asked = {
      ...NEW_SLOT,
      projectId: "someone-elses",
      environmentId: "env",
      dispatch: true,
      conformance: true,
      pendingTtlMs: 24 * 60 * 60_000,
    };
    await call(`/feed/p1/${SESSION}/slots`, asked);
    const forced = {
      ...NEW_SLOT,
      projectId: "p1",
      environmentId: null,
      dispatch: false,
      pendingTtlMs: 15 * 60_000,
    };
    expect(lastCall().body).toEqual(forced);
    await call(`/run/p1/${SESSION}/slots`, asked);
    expect(lastCall().body).toEqual({ ...forced, conformance: true });
  });

  it.each([
    ["feed", "append", {}],
    ["feed", "dispatch", { dispatch: true }],
    ["feed", "conformance-probe", {}],
    ["run", "secret", {}],
    ["run", "rotate", {}],
    ["feed", "conformance-observations", undefined],
    ["run", "state", undefined],
  ])("refuses %s %s", async (scope, action, body) => {
    const refused = await call(`/${scope}/p1/${SESSION}/slots/${SLOT}/${action}`, body);
    expect(refused.status).toBe(404);
    expect(worker).not.toHaveBeenCalled();
  });

  it("hands a check's wrong answer to the inbox whole", async () => {
    const probe = {
      answerEvents: { status: 410, scope: "first-attempt", headers: { "x-marker": "m" } },
      answerChallenge: { status: 503 },
      trap: true,
    };
    await call(`/run/p1/${SESSION}/slots/${SLOT}/conformance-probe`, probe);
    expect(lastCall().url).toMatch(new RegExp(`/slots/${SLOT}/conformance-probe$`));
    expect(lastCall().body).toEqual(probe);
  });

  it("refuses inbox-wide admin calls and malformed ids", async () => {
    for (const [path, body] of [
      [`/feed/p1/${SESSION}/viewer-epoch`, {}],
      [`/feed/p1/${SESSION}/append`, {}],
      [`/run/p1/${SESSION}/viewer-token`, {}],
      [`/feed/p1/not-an-id/slots`, NEW_SLOT],
      [`/feed/p1/${SESSION}/slots/..%2F..%2Fviewer-epoch/state`, undefined],
    ] as const) {
      expect((await call(path, body)).status, path).toBe(404);
    }
    expect(worker).not.toHaveBeenCalled();
  });

  it("limits new URLs per person, and never a lookup of an existing one", async () => {
    const slots = `/feed/p1/${SESSION}/slots`;
    for (let made = 0; made < RELAY_SLOT_LIMIT; made++) {
      expect((await call(slots, NEW_SLOT)).status).toBe(200);
    }
    const refused = await call(slots, NEW_SLOT);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
    const lookup = { recoverOnly: true, idempotencyKey: "k1" };
    expect((await call(slots, lookup)).status).toBe(200);
    user = "user_b";
    expect((await call(slots, NEW_SLOT)).status).toBe(200);
  });
});

describe("what comes back", () => {
  it("passes on the inbox's answer, uncached, and never the admin token", async () => {
    answer = () =>
      Response.json(
        { error: "inbox_backpressure" },
        { status: 503, headers: { "Retry-After": "7", "X-Internal": "1" } },
      );
    const busy = await call(`/feed/p1/${SESSION}/slots`, NEW_SLOT);
    expect(busy.status).toBe(503);
    expect(await busy.json()).toEqual({ error: "inbox_backpressure" });
    expect(busy.headers.get("Retry-After")).toBe("7");
    expect(busy.headers.get("Cache-Control")).toBe("no-store");
    expect(busy.headers.has("X-Internal")).toBe(false);
    expect(JSON.stringify([...busy.headers])).not.toContain(ADMIN_TOKEN);
    expect(lastCall().init).toMatchObject({
      redirect: "manual",
      headers: { "x-events-inbox-admin-token": ADMIN_TOKEN },
    });
  });

  // A 401 would read as "you are signed out" on the person's laptop.
  it.each([
    ["a refused admin token", () => new Response(null, { status: 401 })],
    ["a redirect", () => Response.redirect("https://elsewhere.test/")],
    [
      "no answer",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("turns %s into 502", async (_name, reply) => {
    answer = reply;
    const failed = await call(`/feed/p1/${SESSION}/slots`, NEW_SLOT);
    expect(failed.status).toBe(502);
    expect(await failed.json()).toMatchObject({ code: "EVENTS_UNAVAILABLE" });
  });

  it.each(["EVENTS_INBOX_ADMIN_TOKEN", "EVENTS_INBOX_VIEWER_KEY"])(
    "answers 503 on a deployment without %s",
    async (name) => {
      vi.stubEnv(name, "");
      const missing = await call(`/feed/p1/${SESSION}/slots`, NEW_SLOT);
      expect(missing.status).toBe(503);
      expect(worker).not.toHaveBeenCalled();
    },
  );
});

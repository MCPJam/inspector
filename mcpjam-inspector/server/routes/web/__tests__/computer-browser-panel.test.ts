/**
 * The Browser Panel data plane. What these tests hold in place:
 *
 *   - the panel is reachable ONLY with a valid browser token whose claims still
 *     match the row's live owner and project;
 *   - watching does not require holding the lease (L10) — the session comes
 *     back whoever has the browser. The STREAM no longer comes back with it:
 *     the noVNC password is a full desktop-control credential, so the route
 *     stopped returning `streamUrl`/`streamPassword` and the pixels are served
 *     out of band by the RFB proxy, which authenticates upstream itself;
 *   - the lease holder is the authenticated user, never a client-supplied
 *     string;
 *   - the panel ATTACHES, it never reserves — someone opening a panel cannot
 *     provision a machine.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  createComputerBrowserPanelRoutes,
  resetPanelActivityThrottleForTests,
  type BrowserPanelDeps,
} from "../computer-browser-panel";

const CLAIMS = {
  userId: "users_1",
  computerId: "computers_1",
  projectId: "projects_1",
};

const SESSION = {
  sessionId: "sessions_1",
  computerId: "computers_1",
  bootId: "boot-1",
  browserdToken: "daemon-secret",
  browserdPort: 8791,
  publicOrigin: "https://box-8791.e2b.dev",
  streamUrl: "https://box-6080.e2b.dev/vnc.html",
  streamPassword: "stream-pw",
  bundleHash: "hash-1",
  contextMode: "persistent" as const,
};

function build(over: Partial<BrowserPanelDeps> = {}) {
  const leaseAction = vi.fn(async () => ({
    took: true,
    lease: { state: "held" as const, holder: CLAIMS.userId, bootId: "boot-1" },
  }));
  const lease = vi.fn(async () => ({
    state: "free" as const,
    bootId: "boot-1",
  }));
  const attachSession = vi.fn(async () => {});
  const sendInput = vi.fn(
    async (_args: { holder: string; events: unknown[]; tabId?: string }) => ({
      ok: true as const,
    }),
  );
  const touchSession = vi.fn(async () => ({ counted: true }));
  const touchActivity = vi.fn(async () => {});
  const wakeComputer = vi.fn(async () => ({
    ok: true as const,
    status: 200,
    value: { ok: "waking", status: "waking" as const },
  }));
  const lookupSession = vi.fn(async () => ({
    reachable: true,
    session: SESSION,
  }));

  const app = createComputerBrowserPanelRoutes({
    configured: () => true,
    verifyToken: (async () => CLAIMS) as BrowserPanelDeps["verifyToken"],
    sandboxInfo: (async () => ({
      ok: true,
      value: {
        ownerUserId: CLAIMS.userId,
        projectId: CLAIMS.projectId,
        providerComputerId: "sbx_1",
        status: "ready",
      },
    })) as unknown as BrowserPanelDeps["sandboxInfo"],
    wakeComputer: wakeComputer as unknown as BrowserPanelDeps["wakeComputer"],
    lookupSession:
      lookupSession as unknown as BrowserPanelDeps["lookupSession"],
    touchSession: touchSession as unknown as BrowserPanelDeps["touchSession"],
    touchActivity:
      touchActivity as unknown as BrowserPanelDeps["touchActivity"],
    bundleHash: () => "hash-1",
    attachSession,
    createClient: () =>
      ({
        lease,
        leaseAction,
        sendInput,
        status: async () => ({ kind: "ok", bootId: SESSION.bootId }),
      }) as never,
    ...over,
  });

  const call = (
    path: string,
    init: RequestInit & { auth?: string | null } = {},
  ) => {
    const headers = new Headers(init.headers);
    if (init.auth !== null) {
      headers.set("authorization", `Bearer ${init.auth ?? "tok"}`);
    }
    return app.request(`http://local${path}`, { ...init, headers });
  };

  return {
    call,
    lease,
    leaseAction,
    sendInput,
    attachSession,
    touchSession,
    touchActivity,
    wakeComputer,
    lookupSession,
  };
}

type Panel = ReturnType<typeof build>;

beforeEach(() => {
  resetPanelActivityThrottleForTests();
});

describe("browser panel — auth", () => {
  it("401s an invalid or missing token, with one message for every rejection", async () => {
    const { call } = build({
      verifyToken: (async () => null) as BrowserPanelDeps["verifyToken"],
    });
    for (const path of ["/session", "/lease", "/input", "/keepalive"]) {
      const res = await call(path, {
        method: path === "/session" ? "GET" : "POST",
        body:
          path === "/session"
            ? undefined
            : JSON.stringify({
                action: "acquire",
                events: [{ type: "text", text: "x" }],
              }),
      });
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({
        error: "Invalid or expired browser token.",
      });
    }
  });

  it("401s a token whose claims no longer match the row's owner", async () => {
    // The mint authorized this ~60s ago; ownership can change inside that
    // window, and the panel shows a live screen.
    const { call } = build({
      sandboxInfo: (async () => ({
        ok: true,
        value: {
          ownerUserId: "users_SOMEONE_ELSE",
          projectId: CLAIMS.projectId,
          providerComputerId: "sbx_1",
        },
      })) as unknown as BrowserPanelDeps["sandboxInfo"],
    });
    expect((await call("/session")).status).toBe(401);
  });

  it("401s a token minted for another project", async () => {
    const { call } = build({
      sandboxInfo: (async () => ({
        ok: true,
        value: {
          ownerUserId: CLAIMS.userId,
          projectId: "projects_OTHER",
          providerComputerId: "sbx_1",
        },
      })) as unknown as BrowserPanelDeps["sandboxInfo"],
    });
    expect((await call("/session")).status).toBe(401);
  });

  it("503s when computers are not configured on this server", async () => {
    const { call } = build({ configured: () => false });
    expect((await call("/session")).status).toBe(503);
  });
});

describe("browser panel — GET /session", () => {
  it("returns the session and who holds the browser", async () => {
    const { call } = build();
    const res = await call("/session");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      ok: true,
      bootId: "boot-1",
      lease: { state: "free" },
    });
  });

  it("NEVER returns the stream credentials", async () => {
    // They used to be here, and the panel put them straight into an iframe
    // `src`. The VNC password is full keyboard and mouse on the member's
    // desktop — the daemon's lease gates model commands, not VNC input — so
    // in the DOM it was a control credential readable by anything on the page.
    // The browser now watches through the server-side RFB proxy instead.
    const { call } = build();
    const body = await (await call("/session")).json();
    expect(body).not.toHaveProperty("streamUrl");
    expect(body).not.toHaveProperty("streamPassword");
    expect(JSON.stringify(body)).not.toContain(SESSION.streamPassword);
  });

  it("still serves the session while someone else HOLDS the lease (L10)", async () => {
    // View by default. Gating the view behind "take control" would make people
    // take control just to look, which is the disruptive action.
    const { call } = build({
      createClient: () =>
        ({
          lease: async () => ({
            state: "held",
            holder: "users_other",
            bootId: "boot-1",
          }),
          leaseAction: async () => ({ took: false, lease: { state: "held" } }),
        }) as never,
    });
    const body = await (await call("/session")).json();
    expect(body.ok).toBe(true);
    expect(body.lease).toMatchObject({ state: "held", holder: "users_other" });
  });

  it("degrades to lease:unknown rather than failing when the daemon is unreachable", async () => {
    const { call } = build({
      createClient: () =>
        ({
          lease: async () => {
            throw new Error("connect ECONNREFUSED");
          },
          leaseAction: async () => ({ took: false, lease: { state: "free" } }),
        }) as never,
    });
    const res = await call("/session");
    expect(res.status).toBe(200);
    expect((await res.json()).lease).toEqual({ state: "unknown" });
  });

  it("409s with no session, and does NOT attach unless asked", async () => {
    const { call, attachSession } = build({
      lookupSession: (async () => ({
        reachable: true,
        session: null,
      })) as unknown as BrowserPanelDeps["lookupSession"],
    });
    const res = await call("/session");
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("no_browser_session");
    expect(attachSession).not.toHaveBeenCalled();
  });

  it("attaches on ensure=1, then answers from the recorded row", async () => {
    let session: typeof SESSION | null = null;
    const lookupSession = vi.fn(async () => ({ reachable: true, session }));
    const attachSession = vi.fn(async () => {
      session = SESSION;
    });
    const { call } = build({
      lookupSession:
        lookupSession as unknown as BrowserPanelDeps["lookupSession"],
      attachSession,
    });
    const res = await call("/session?ensure=1");
    expect(res.status).toBe(200);
    expect(attachSession).toHaveBeenCalledOnce();
    // The row, not the attach's return value, is the source of truth — the
    // attach may have adopted another replica's session.
    expect(lookupSession).toHaveBeenCalledTimes(2);
  });
});

describe("browser panel — POST /lease", () => {
  it("names the AUTHENTICATED user as the holder, ignoring the body", async () => {
    // A client-chosen holder could hand back a lease it never took, resuming
    // the agent while someone else is still typing.
    const { call, leaseAction } = build();
    await call("/lease", {
      method: "POST",
      body: JSON.stringify({ action: "acquire", holder: "somebody-else" }),
    });
    expect(leaseAction).toHaveBeenCalledWith(
      expect.objectContaining({ action: "acquire", holder: CLAIMS.userId }),
    );
  });

  it("passes acquire / heartbeat / resume through and rejects anything else", async () => {
    const { call, leaseAction } = build();
    for (const action of ["acquire", "heartbeat", "resume"]) {
      const res = await call("/lease", {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      expect(res.status).toBe(200);
    }
    expect(leaseAction).toHaveBeenCalledTimes(3);

    for (const bad of [{ action: "steal" }, { action: 7 }, {}]) {
      const res = await call("/lease", {
        method: "POST",
        body: JSON.stringify(bad),
      });
      expect(res.status).toBe(400);
    }
    const malformed = await call("/lease", { method: "POST", body: "{nope" });
    expect(malformed.status).toBe(400);
    expect(leaseAction).toHaveBeenCalledTimes(3);
  });

  it("409s an acquire that did not take", async () => {
    const { call } = build({
      createClient: () =>
        ({
          lease: async () => ({ state: "free", bootId: "boot-1" }),
          leaseAction: async () => ({
            took: false,
            lease: { state: "held", holder: "users_other", bootId: "boot-1" },
          }),
        }) as never,
    });
    const res = await call("/lease", {
      method: "POST",
      body: JSON.stringify({ action: "acquire" }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      ok: false,
      lease: { holder: "users_other" },
    });
  });

  it("409s when there is no browser to take", async () => {
    const { call } = build({
      lookupSession: (async () => ({
        reachable: true,
        session: null,
      })) as unknown as BrowserPanelDeps["lookupSession"],
    });
    const res = await call("/lease", {
      method: "POST",
      body: JSON.stringify({ action: "acquire" }),
    });
    expect(res.status).toBe(409);
  });
});

describe("browser panel — POST /keepalive", () => {
  it("touches the session as a panel and reports whether it counted", async () => {
    const { call, touchSession, touchActivity } = build();
    const res = await call("/keepalive", { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, counted: true });
    expect(touchSession).toHaveBeenCalledWith({
      sessionId: SESSION.sessionId,
      kind: "panel",
    });
    expect(touchActivity).toHaveBeenCalledOnce();
  });

  it("does NOT keep the machine awake once the backend stops counting the panel", async () => {
    // A tab left open over a weekend must not hold a computer running; the
    // ceiling lives server-side and this route obeys it.
    const { call, touchActivity } = build({
      touchSession: (async () => ({
        counted: false,
      })) as unknown as BrowserPanelDeps["touchSession"],
    });
    expect(await (await call("/keepalive", { method: "POST" })).json()).toEqual(
      {
        ok: true,
        counted: false,
      },
    );
    expect(touchActivity).not.toHaveBeenCalled();
  });

  it("throttles the computer-activity touch across rapid beats", async () => {
    const { call, touchActivity } = build();
    await call("/keepalive", { method: "POST" });
    await call("/keepalive", { method: "POST" });
    await call("/keepalive", { method: "POST" });
    expect(touchActivity).toHaveBeenCalledOnce();
  });

  it("409s when there is no session to keep alive", async () => {
    const { call } = build({
      lookupSession: (async () => ({
        reachable: true,
        session: null,
      })) as unknown as BrowserPanelDeps["lookupSession"],
    });
    expect((await call("/keepalive", { method: "POST" })).status).toBe(409);
  });
});

describe("browser panel — forwarding a person's input", () => {
  const EVENTS = [{ type: "text", text: "hunter2" }];

  const post = (panel: Panel, body: unknown) =>
    panel.call("/input", { method: "POST", body: JSON.stringify(body) });

  it("names the AUTHENTICATED user as the holder, never the caller", async () => {
    // The daemon admits input when `holder === lease.holder`. A holder read
    // off the body would let anyone who echoed the right id type into somebody
    // else's held session — which is a password field, mid-login.
    const f = build();
    const res = await post(f, {
      events: EVENTS,
      holder: "users_VICTIM",
      tabId: "tab-2",
    });
    expect(res.status).toBe(200);
    expect(f.sendInput).toHaveBeenCalledWith(
      expect.objectContaining({ holder: CLAIMS.userId, tabId: "tab-2" }),
    );
    expect(f.sendInput.mock.calls[0]?.[0]).not.toMatchObject({
      holder: "users_VICTIM",
    });
  });

  it("passes a lease refusal through as 423 rather than an error", async () => {
    const f = build({
      createClient: () =>
        ({
          lease: vi.fn(),
          leaseAction: vi.fn(),
          sendInput: vi.fn(async () => ({
            ok: false as const,
            status: 423,
            error: "lease_held",
          })),
        }) as never,
    });
    const res = await post(f, { events: EVENTS });
    expect(res.status).toBe(423);
    expect(await res.json()).toMatchObject({ error: "lease_held" });
  });

  it("keeps 404 for a tab that is gone", async () => {
    const f = build({
      createClient: () =>
        ({
          lease: vi.fn(),
          leaseAction: vi.fn(),
          sendInput: vi.fn(async () => ({
            ok: false as const,
            status: 404,
            error: "unknown_tab",
          })),
        }) as never,
    });
    expect((await post(f, { events: EVENTS, tabId: "gone" })).status).toBe(404);
  });

  it("does not dress a MALFORMED batch up as a lease refusal", async () => {
    // 423 means somebody else has this browser. Answering it to a batch the
    // daemon simply could not read sends a pane looking for a holder who does
    // not exist — and, worse, tells it to wait for a hand-back that will never
    // come.
    for (const status of [400, 413] as const) {
      const f = build({
        createClient: () =>
          ({
            lease: vi.fn(),
            leaseAction: vi.fn(),
            sendInput: vi.fn(async () => ({
              ok: false as const,
              status,
              error: "nope",
            })),
          }) as never,
      });
      expect((await post(f, { events: EVENTS })).status).toBe(status);
    }
  });

  it("slices an oversized batch instead of failing the whole thing", async () => {
    const f = build();
    await post(f, {
      events: Array.from({ length: 200 }, () => ({ type: "text", text: "a" })),
    });
    expect(f.sendInput.mock.calls[0]?.[0].events).toHaveLength(64);
  });

  it("400s a body with no events at all", async () => {
    const f = build();
    expect((await post(f, { events: [] })).status).toBe(400);
    expect((await post(f, {})).status).toBe(400);
    expect(f.sendInput).not.toHaveBeenCalled();
  });

  it("refuses a batch that is not input, rather than counting it as use", async () => {
    // The daemon's dispatcher ignores a type it does not know, so nonsense
    // came back 200 having done nothing — and was counted as REAL USE, which
    // is what defers the idle sweep. A caller with a valid token could hold a
    // metered box awake forever without touching the browser.
    for (const bad of [
      [{ type: "nonsense" }],
      [{ type: "mouse_move", x: "10", y: 4 }],
      [{ type: "mouse_down", x: 1, y: 1, button: "elbow" }],
      [{ type: "key_down", key: "" }],
      [null],
      // One good event does not launder the batch it arrived in.
      [{ type: "text", text: "a" }, { type: "nope" }],
    ]) {
      const f = build();
      const res = await post(f, { events: bad });
      expect(res.status).toBe(400);
      expect(f.sendInput).not.toHaveBeenCalled();
      expect(f.touchActivity).not.toHaveBeenCalled();
    }
  });

  it("400s a null body instead of falling over on it", async () => {
    // `null` is valid JSON, so the parse resolved and the read of `.events`
    // threw a TypeError past every try below — a 500 for what is plainly a bad
    // request.
    const f = build();
    const res = await f.call("/input", { method: "POST", body: "null" });
    expect(res.status).toBe(400);
    expect(f.sendInput).not.toHaveBeenCalled();
  });

  it("does not dress an UPSTREAM failure up as a lease refusal", async () => {
    // 423 tells a pane to wait for a hand-back. Answering it to a daemon that
    // rejected our stored bearer sets the pane waiting on a holder who does
    // not exist, forever.
    const f = build({
      createClient: () =>
        ({
          lease: vi.fn(),
          leaseAction: vi.fn(),
          sendInput: vi.fn(async () => ({
            ok: false as const,
            status: 401,
            error: "unauthorized",
          })),
        }) as never,
    });
    expect((await post(f, { events: EVENTS })).status).toBe(502);
  });

  it("409s when no browser is running on that computer", async () => {
    const f = build({
      lookupSession: (async () => ({
        reachable: true,
        session: null,
      })) as unknown as BrowserPanelDeps["lookupSession"],
    });
    expect((await post(f, { events: EVENTS })).status).toBe(409);
  });

  it("counts a person typing as REAL USE, not as an open panel", async () => {
    // The panel keepalive stops counting once the last real command is old
    // enough — which is exactly this case, because somebody who took control
    // to solve a CAPTCHA issues no agent commands at all. Touched as a panel,
    // their box would hibernate while they were typing into it.
    const f = build();
    await post(f, { events: EVENTS });
    expect(f.touchSession).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "command" }),
    );
    expect(f.touchActivity).toHaveBeenCalledWith({
      computerId: CLAIMS.computerId,
    });
  });

  it("touches once a minute, not once a keystroke", async () => {
    // A touch is a control-plane write and a drag emits input twenty times a
    // second.
    const f = build();
    for (let i = 0; i < 5; i += 1) await post(f, { events: EVENTS });
    expect(f.touchSession).toHaveBeenCalledTimes(1);
    expect(f.touchActivity).toHaveBeenCalledTimes(1);
  });

  it("does NOT hold a machine awake with input the browser refused", async () => {
    // Otherwise a caller with a valid token but no lease could keep somebody
    // else's box out of hibernation forever, sending input that reaches no
    // page at all.
    const f = build({
      createClient: () =>
        ({
          lease: vi.fn(),
          leaseAction: vi.fn(),
          sendInput: vi.fn(async () => ({
            ok: false as const,
            status: 423,
            error: "lease_held",
          })),
        }) as never,
    });
    await post(f, { events: EVENTS });
    expect(f.touchSession).not.toHaveBeenCalled();
    expect(f.touchActivity).not.toHaveBeenCalled();
  });
});

describe("browser panel — is this lease mine?", () => {
  /** A panel whose daemon reports the given lease. */
  const withLease = (state: Record<string, unknown>) =>
    build({
      createClient: () =>
        ({
          lease: vi.fn(async () => state),
          leaseAction: vi.fn(async () => ({ took: true, lease: state })),
          sendInput: vi.fn(),
        }) as never,
    });

  it("tells the pane the browser is theirs, so it need not guess", async () => {
    // The holder is the authenticated user id, which the client never sees.
    // Without this the pane would have to remember "I acquired it" in its own
    // state — and forget across a reload.
    const f = withLease({
      state: "held",
      holder: CLAIMS.userId,
      bootId: "boot-1",
    });
    expect(await (await f.call("/session")).json()).toMatchObject({
      yours: true,
    });
  });

  it("says a PARKED lease is still theirs", async () => {
    // The case that matters. A hold expires into `parked` rather than free —
    // a timer running out is not evidence the private moment ended — and only
    // its holder may hand it back. Reported as somebody else's, a reloading
    // pane would be locked out of a browser it still holds, with nothing but
    // a server restart to clear it.
    const f = withLease({
      state: "parked",
      holder: CLAIMS.userId,
      bootId: "boot-1",
    });
    expect(await (await f.call("/session")).json()).toMatchObject({
      yours: true,
    });
  });

  it("does not claim somebody else's browser", async () => {
    const f = withLease({
      state: "held",
      holder: "users_someone_else",
      bootId: "boot-1",
    });
    expect(await (await f.call("/session")).json()).toMatchObject({
      yours: false,
    });
  });

  it("is false while nobody holds it", async () => {
    const f = withLease({ state: "free", bootId: "boot-1" });
    expect(await (await f.call("/session")).json()).toMatchObject({
      yours: false,
    });
  });

  it("answers on the lease action too, so a take needs no second round trip", async () => {
    const f = withLease({
      state: "held",
      holder: CLAIMS.userId,
      bootId: "boot-1",
    });
    const res = await f.call("/lease", {
      method: "POST",
      body: JSON.stringify({ action: "acquire" }),
    });
    expect(await res.json()).toMatchObject({ ok: true, yours: true });
  });

  it("is false when the daemon could not be asked at all", async () => {
    // `readLease` degrades to `unknown` rather than failing the request. A pane
    // told "yours" on a lease nobody could read would offer a hand-back the
    // daemon will refuse.
    const f = build({
      createClient: () =>
        ({
          lease: vi.fn(async () => {
            throw new Error("unreachable");
          }),
          leaseAction: vi.fn(),
          sendInput: vi.fn(),
        }) as never,
    });
    expect(await (await f.call("/session")).json()).toMatchObject({
      lease: { state: "unknown" },
      yours: false,
    });
  });
});

describe("POST /profile/export", () => {
  it("calls exportProfile ON its client, not detached from it", async () => {
    // THE REGRESSION, and the reason it was invisible: the real client is a
    // CLASS whose `exportProfile` reaches `this.request(...)`, while every
    // other test here injects an object literal that survives losing its
    // receiver. The route pulled the method off the instance and called it
    // bare, so export threw a TypeError and 502'd in production while the
    // suite stayed green. The fake below is a class for exactly that reason —
    // do not simplify it to an object literal.
    class FakeBrowserdClient {
      readonly marker = "bound";
      async exportProfile(): Promise<Uint8Array> {
        // Throws a TypeError when invoked without its receiver, which is
        // precisely what the bug did.
        if (this.marker !== "bound") throw new Error("wrong receiver");
        return new Uint8Array([1, 2, 3]);
      }
    }
    const panel = build({
      createClient: (() => new FakeBrowserdClient()) as never,
      lookupSession: (async () => ({
        reachable: true,
        session: { ...SESSION, logicalSessionId: "logical_1" },
      })) as never,
    });

    const res = await panel.call("/profile/export", { method: "POST" });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/gzip");
    // The DURABLE identity, not `SESSION.sessionId`. The boot row's id is
    // replaced on every relaunch, so provenance recorded against it points at
    // a row that disappears — and it would disagree with what the local export
    // path reports for the same browser.
    expect(res.headers.get("x-browser-session-id")).toBe("logical_1");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(
      new Uint8Array([1, 2, 3]),
    );
  });

  it("sends no session header when the browser has no durable identity", async () => {
    // Omitted rather than falling back to the boot row: absent means "this
    // archive is not tied to a conversation", which is true, and which the
    // boot row's id would misstate.
    class FakeBrowserdClient {
      readonly marker = "bound";
      async exportProfile(): Promise<Uint8Array> {
        if (this.marker !== "bound") throw new Error("wrong receiver");
        return new Uint8Array([1]);
      }
    }
    const panel = build({
      createClient: (() => new FakeBrowserdClient()) as never,
    });

    const res = await panel.call("/profile/export", { method: "POST" });

    expect(res.status).toBe(200);
    expect(res.headers.get("x-browser-session-id")).toBeNull();
  });

  it("answers 409 when the daemon cannot export a profile", async () => {
    const panel = build({ createClient: (() => ({})) as never });
    const res = await panel.call("/profile/export", { method: "POST" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      error: "profile_export_unavailable",
    });
  });
});

it.each(["/state", "/pane-command", "/viewport"])(
  "routes %s to the authenticated conversation sandbox",
  async (path) => {
    const lookup = vi.fn(async () => ({
      reachable: true,
      session: {
        ...SESSION,
        target: "sandbox",
        computerId: undefined,
        sandboxRowId: "sandbox_1",
        logicalSessionId: "logical_1",
        watched: true,
      },
    }));
    const viewport = { width: 1400, height: 900, revision: 1 };
    const paneViewport = vi.fn(async () => viewport);
    const { call } = build({
      verifyToken: (async () => ({
        userId: CLAIMS.userId,
        projectId: CLAIMS.projectId,
        sandboxRowId: "sandbox_1",
        sessionId: "logical_1",
      })) as BrowserPanelDeps["verifyToken"],
      lookupSession: lookup as unknown as BrowserPanelDeps["lookupSession"],
      createClient: () =>
        ({
          paneState: async () => ({ seq: 1, tabs: [], viewport }),
          paneCommand: async () => ({ ok: true }),
          paneViewport,
        }) as never,
    });
    const response = await call(
      path,
      path === "/state"
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(
              path === "/viewport"
                ? { width: 1400, height: 900, policy: "followPane" }
                : { command: { op: "reload" } },
            ),
          },
    );
    expect(response.status).toBe(200);
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRowId: "sandbox_1", watched: true }),
    );
    if (path === "/viewport")
      expect(paneViewport).toHaveBeenCalledWith({
        width: 1400,
        height: 900,
        policy: "followPane",
      });
  },
);

it("refuses an awake sandbox with an unhealthy or different daemon", async () => {
  for (const status of [
    { kind: "ok", bootId: "different" },
    { kind: "unreachable" },
  ]) {
    const { call, attachSession } = build({
      verifyToken: async () =>
        ({
          userId: CLAIMS.userId,
          projectId: CLAIMS.projectId,
          sandboxRowId: "box-row",
        }) as never,
      sandboxInfo: async () =>
        ({
          ok: true,
          value: {
            ownerUserId: CLAIMS.userId,
            projectId: CLAIMS.projectId,
            providerComputerId: "box",
            status: "live",
          },
        }) as never,
      lookupSession: async () =>
        ({
          reachable: true,
          session: {
            ...SESSION,
            computerId: undefined,
            sandboxRowId: "box-row",
          },
        }) as never,
      createClient: () => ({ status: async () => status }) as never,
    });
    const response = await call("/session");
    expect(response.status).toBe(503);
    expect(attachSession).not.toHaveBeenCalled();
  }
});

it("answers a paused sandbox as asleep without asking its daemon", async () => {
  // The daemon is not running, so asking it would fail. A paused pane reads
  // this answer to notice a desktop something else woke.
  const status = vi.fn(async () => ({ kind: "unreachable" }));
  const lease = vi.fn();
  const { call } = build({
    verifyToken: async () =>
      ({
        userId: CLAIMS.userId,
        projectId: CLAIMS.projectId,
        sandboxRowId: "box-row",
      }) as never,
    sandboxInfo: async () =>
      ({
        ok: true,
        value: {
          ownerUserId: CLAIMS.userId,
          projectId: CLAIMS.projectId,
          providerComputerId: "box",
          status: "sleeping",
        },
      }) as never,
    lookupSession: async () =>
      ({
        reachable: true,
        session: { ...SESSION, computerId: undefined, sandboxRowId: "box-row" },
      }) as never,
    createClient: () => ({ status, lease }) as never,
  });
  const response = await call("/session");
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    ok: true,
    bootId: "boot-1",
    asleep: true,
    lease: { state: "unknown" },
    yours: false,
  });
  expect(status).not.toHaveBeenCalled();
  expect(lease).not.toHaveBeenCalled();
});

/**
 * Waking is a CONTROL-PLANE act, not a side effect of attaching.
 *
 * Connecting to a paused E2B box resumes it, so the attach below would wake the
 * machine on its own — and leave the row `hibernating`, which means running,
 * unmetered, and skipped by every idle sweep. Since hosted browsers are now
 * reclaimed within a couple of minutes of nobody watching, that would happen on
 * every panel re-show.
 */
describe("browser panel — ensure wakes a sleeping box", () => {
  /**
   * Successive answers from `sandbox-info`, the last one repeating.
   *
   * The FIRST is what `authorize` reads (and hands to the ensure path, rather
   * than paying for a second round trip); the rest are the wake poll.
   */
  function withStatuses(
    statuses: string[],
    over: Partial<BrowserPanelDeps> = {},
  ) {
    let call = 0;
    return build({
      sandboxInfo: (async () => ({
        ok: true,
        value: {
          ownerUserId: CLAIMS.userId,
          projectId: CLAIMS.projectId,
          providerComputerId: "sbx_1",
          status: statuses[Math.min(call++, statuses.length - 1)],
        },
      })) as unknown as BrowserPanelDeps["sandboxInfo"],
      ...over,
    });
  }

  it("wakes a hibernating computer before attaching to it", async () => {
    const panel = withStatuses(["hibernating", "ready"]);

    const res = await panel.call("/session?ensure=1");

    expect(res.status).toBe(200);
    expect(panel.wakeComputer).toHaveBeenCalledWith({
      computerId: CLAIMS.computerId,
    });
  });

  it("does not wake a box that is already awake", async () => {
    const panel = withStatuses(["ready"]);

    const res = await panel.call("/session?ensure=1");

    expect(res.status).toBe(200);
    expect(panel.wakeComputer).not.toHaveBeenCalled();
  });

  it("never wakes without ensure — watching must not resume a parked box", async () => {
    const panel = withStatuses(["hibernating"]);

    await panel.call("/session");

    expect(panel.wakeComputer).not.toHaveBeenCalled();
  });

  it("says a parked box is asleep, without reaching its daemon or waking it", async () => {
    const panel = withStatuses(["hibernating"]);

    const res = await panel.call("/session");

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      asleep: true,
      lease: { state: "unknown" },
      yours: false,
    });
    expect(panel.lease).not.toHaveBeenCalled();
    expect(panel.wakeComputer).not.toHaveBeenCalled();
    expect(panel.attachSession).not.toHaveBeenCalled();
  });

  it("says an awake box is not asleep, read with or without ensure", async () => {
    for (const path of ["/session", "/session?ensure=1"]) {
      const panel = withStatuses(["ready"]);
      const res = await panel.call(path);
      expect(await res.json()).toMatchObject({
        asleep: false,
        lease: { state: "free" },
      });
    }
    // A box ensure just woke is awake, whatever authorize read before it.
    const woken = withStatuses(["hibernating", "ready"]);
    expect(await (await woken.call("/session?ensure=1")).json()).toMatchObject({
      asleep: false,
    });
  });

  it("waits for a wake already in flight rather than asking twice", async () => {
    const panel = withStatuses(["waking", "ready"]);

    const res = await panel.call("/session?ensure=1");

    expect(res.status).toBe(200);
    // Another replica (or an earlier re-show) already asked.
    expect(panel.wakeComputer).not.toHaveBeenCalled();
  });

  it("503s rather than attaching to a box that never comes back", async () => {
    vi.useFakeTimers();
    try {
      const panel = withStatuses(["hibernating", "waking"]);
      const pending = panel.call("/session?ensure=1");
      await vi.advanceTimersByTimeAsync(15_000);
      const res = await pending;

      expect(res.status).toBe(503);
      expect((await res.json()).error).toBe("browser_unavailable");
      // The pane retries on its own visibility-gated backoff; holding the
      // request open would just move the wait somewhere less interruptible.
      expect(panel.attachSession).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls through when the control plane has no wake route yet", async () => {
    // This is a cost optimisation, not a correctness gate: an inspector that
    // failed closed here would take the panel down with it during a rollout
    // where the backend has not deployed. Attaching still resumes the box the
    // old way, which is exactly the pre-change behaviour.
    const panel = withStatuses(["hibernating"], {
      wakeComputer: (async () => ({
        ok: false,
        status: 404,
        error: "Not Found",
      })) as unknown as BrowserPanelDeps["wakeComputer"],
    });

    const res = await panel.call("/session?ensure=1");

    expect(res.status).toBe(200);
  });
});

describe("browser panel — holding the browser is being here", () => {
  it("reports presence when a lease is taken or beaten", async () => {
    // The VNC tier opens no frame socket, so its pane never pings — this is
    // the only thing telling the control plane somebody is at the machine.
    // And a lease holder is the strongest case there is: they may be mid-login
    // or mid-2FA, and reclaiming the box under them is the failure to avoid.
    for (const action of ["acquire", "heartbeat", "resume"]) {
      resetPanelActivityThrottleForTests();
      const panel = build();

      const res = await panel.call("/lease", {
        method: "POST",
        body: JSON.stringify({ action }),
      });

      expect(res.status).toBe(200);
      expect(panel.touchSession).toHaveBeenCalledWith({
        sessionId: SESSION.sessionId,
        kind: "panel",
      });
    }
  });

  it("does not report presence for a lease it failed to take", async () => {
    resetPanelActivityThrottleForTests();
    const panel = build({
      createClient: () =>
        ({
          lease: async () => ({ state: "held", bootId: "boot-1" }),
          leaseAction: async () => ({
            took: false,
            lease: { state: "held", holder: "users_other", bootId: "boot-1" },
          }),
          status: async () => ({ kind: "ok", bootId: SESSION.bootId }),
        }) as never,
    });

    const res = await panel.call("/lease", {
      method: "POST",
      body: JSON.stringify({ action: "acquire" }),
    });

    expect(res.status).toBe(409);
    expect(panel.touchSession).not.toHaveBeenCalled();
  });

  it("throttles presence rather than writing once per heartbeat", async () => {
    resetPanelActivityThrottleForTests();
    const panel = build();

    for (let i = 0; i < 4; i += 1) {
      await panel.call("/lease", {
        method: "POST",
        body: JSON.stringify({ action: "heartbeat" }),
      });
    }

    expect(panel.touchSession).toHaveBeenCalledTimes(1);
  });
});

it.each([undefined, "conversation"])("serves a view-only Linux session without consulting E2B or admitting control (%s)", async (sessionId) => {
  let bound = true;
  const { call, lookupSession, leaseAction, sendInput } = build({
    verifyToken: async () => ({ ...CLAIMS, sessionId }),
    sandboxInfo: async ({ browserSessionId }) => ({
      ok: true,
      value: {
        ...CLAIMS,
        browserSessionId: bound ? browserSessionId : "other",
        ownerUserId: CLAIMS.userId,
        providerComputerId: "desktop",
        pool: "test",
        provider: "agent-sandbox",
        status: "ready",
      },
    }),
  });
  const { DesktopViewer } = await import("../../../services/browserd/desktop-viewer");
  const grant = vi.spyOn(DesktopViewer.prototype, "grant").mockResolvedValue({
    provider: "agent-sandbox",
    providerComputerId: "desktop",
    pool: "test",
    viewerUrl: "https://viewer.example",
    access: { scope: "status", pass: "private-pass", refreshAt: Date.now()+30000, expiresAt: Date.now()+60000 },
  });
  const fetchStatus = vi.fn(async () => Response.json({ bootId: "linux" }));
  vi.stubGlobal("fetch", fetchStatus);
  try {
    const response = await call("/session?ensure=1");
    const body = await response.json();
    expect(body).toMatchObject({ viewOnly: true, bootId: "linux", yours: false });
    expect(JSON.stringify(body)).not.toContain("private-pass");
    for (const path of ["/lease", "/input", "/state", "/viewport", "/pane-command"]) {
      expect((await call(path, {method: path === "/state" ? "GET" : "POST"})).status).toBe(401);
    }
    const archive = await call("/profile/export", { method: "POST" });
    expect(archive.status).toBe(200);
    expect(archive.headers.get("x-browser-session-id")).toBe(sessionId ?? null);
    bound = false;
    expect((await call("/session")).status).toBe(401);
    expect(fetchStatus).toHaveBeenCalledTimes(2);
    expect(lookupSession).not.toHaveBeenCalled();
    expect(leaseAction).not.toHaveBeenCalled();
    expect(sendInput).not.toHaveBeenCalled();
  } finally {
    grant.mockRestore();
    vi.unstubAllGlobals();
  }
});

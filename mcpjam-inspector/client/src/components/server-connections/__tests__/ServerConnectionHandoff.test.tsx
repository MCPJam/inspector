/**
 * The handoff page.
 *
 * What is pinned here is the handling of the two values that must not linger:
 * the single-use handoff token, which has to leave the address bar the moment
 * it is spent, and the marker written before the OAuth redirect, which has to
 * be cleared the moment the callback is consumed. Both failures are invisible
 * in a working flow — the page looks identical either way — and both leave a
 * live artifact behind: a token in `history` that a share or a `Referer` can
 * carry, and a marker that hijacks the next unrelated `/oauth/callback` in the
 * same tab.
 *
 * The polling rule is here for the same reason: the page must stop asking on
 * every status the user has to act on, or it renders a spinner over a button
 * only they can press.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
const authkit = vi.hoisted(() => ({
  isLoading: false,
  getAccessToken: vi.fn(async (): Promise<string | undefined> => undefined),
  signIn: vi.fn(async () => undefined),
  signOut: vi.fn(async () => undefined),
  user: null as { email?: string } | null,
}));

// The page is mounted inside <AuthKitProvider> by `main.tsx`; the hook is the
// only part of it this component touches.
vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    isLoading: authkit.isLoading,
    getAccessToken: authkit.getAccessToken,
    signIn: authkit.signIn,
    signOut: authkit.signOut,
    user: authkit.user,
  }),
}));

import { ServerConnectionHandoff } from "../ServerConnectionHandoff";
import {
  clearPendingAuthorization,
  readPendingAuthorization,
  rememberClaimedHandoff,
  rememberPendingAuthorization,
  takeHandoffSignInReturn,
} from "@/lib/server-connection-handoff";
import {
  captureOAuthCallbackFromUrl,
  readOAuthCallbackParams,
  resetOAuthCallbackInboxForTests,
} from "@/lib/oauth-callback-inbox";

const ORIGIN = "https://app.mcpjam.test";
// Carries the `state` the marker binds to; the callbacks below return it.
const AUTH_URL = "https://auth.example.com/authorize?client_id=c&state=st";

function stateBody(overrides: Record<string, unknown> = {}) {
  return {
    requestId: "scr_1",
    status: "awaiting_project",
    live: true,
    displayUrl: "https://target.example.com/mcp?key=REDACTED",
    hasQuery: true,
    requestedName: "Target",
    serverName: null,
    isGuestOwner: false,
    errorCode: null,
    errorMessage: null,
    errorRetryable: null,
    projects: [{ id: "proj_1", name: "Personal" }],
    ...overrides,
  };
}

/** Routes by path so a test can assert what was called without caring about
 * the order the component happens to call things in. */
function mockApi(handlers: Record<string, () => unknown>) {
  const calls: Array<{ path: string; body: unknown }> = [];
  const fetchMock = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace("/api/web/server-connections", "");
      calls.push({
        path,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      const handler = handlers[path];
      if (!handler) {
        return new Response(JSON.stringify({ message: "unhandled" }), {
          status: 500,
        });
      }
      // A handler may return its own `Response` when the status is the point of
      // the test; anything else is the 200 body.
      const result = handler();
      return result instanceof Response
        ? result
        : new Response(JSON.stringify(result), { status: 200 });
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

function goTo(path: string, search = "") {
  window.history.replaceState({}, "", `${path}${search}`);
}

// `window.location` is deliberately NOT stubbed. The component reads
// `pathname` and `search` from it, and those are accessors — a stub built by
// spreading the real location silently drops them, which makes every route
// look like "no route" and the page quietly falls through to a plain state
// fetch. Nothing below triggers a navigation, so the real object is fine.

afterEach(() => {
  clearPendingAuthorization();
  resetOAuthCallbackInboxForTests();
  // The claimed-handoff record is deliberately localStorage, so it outlives a
  // tab — and would outlive a test too.
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  goTo("/");
});

describe("the claim", () => {
  it("spends the token and takes it out of the address bar", async () => {
    const calls = mockApi({
      "/claim": () => ({ requestId: "scr_1", status: "awaiting_project" }),
      "/state": () => stateBody(),
    });
    goTo("/connect/server/handoff-token-abc");

    render(<ServerConnectionHandoff />);
    await screen.findByText("Personal");

    // Located by path, not by index: the claim is now preceded by a
    // best-effort token exchange that proves who the visitor is, and which
    // call lands first is not the property this test is about.
    expect(calls.find((call) => call.path === "/claim")).toEqual({
      path: "/claim",
      body: { handoffToken: "handoff-token-abc" },
    });
    // The token is single-use and must not survive in a URL that a share, a
    // bookmark, or a `Referer` header could carry onward.
    expect(window.location.pathname).toBe("/connect/server/request/scr_1");
    expect(window.location.href).not.toContain("handoff-token-abc");
  });

  it("does not re-claim when the page is already on a request path", async () => {
    const calls = mockApi({ "/state": () => stateBody() });
    goTo("/connect/server/request/scr_1");

    render(<ServerConnectionHandoff />);
    await screen.findByText("Personal");

    expect(calls.some((call) => call.path === "/claim")).toBe(false);
  });

  it("says the link was opened elsewhere, never that the visitor used it", async () => {
    // Most arrivals here are incognito, a second machine, or a chat client's
    // preview crawler spending the link first — people who did not use it and
    // would read the old "you already used this" as the page being wrong.
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              message: "Connection request not found",
              details: { reason: "REQUEST_NOT_FOUND" },
            }),
            { status: 404 },
          ),
      ),
    );
    goTo("/connect/server/dead-token");

    render(<ServerConnectionHandoff />);

    expect(
      await screen.findByText("This link was opened somewhere else"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Connection links only work in the browser that first opened them. Create a new link from the CLI to connect again.",
      ),
    ).toBeInTheDocument();
  });

  it("resumes from the continuation cookie when the owner reopens their link", async () => {
    // The claim is spent, but this browser is the one that spent it: the cookie
    // it set still answers /state. Burning the retry here is the bug.
    const calls = mockApi({
      "/claim": () =>
        new Response(
          JSON.stringify({
            message: "Connection request not found",
            details: { reason: "REQUEST_NOT_FOUND" },
          }),
          { status: 404 },
        ),
      "/state": () => stateBody(),
    });
    rememberClaimedHandoff("spent-token", "scr_1");
    goTo("/connect/server/spent-token");

    render(<ServerConnectionHandoff />);
    await screen.findByText("Personal");

    expect(
      screen.queryByText("This link was opened somewhere else"),
    ).not.toBeInTheDocument();
    expect(calls.some((call) => call.path === "/state")).toBe(true);
    // The spent token leaves the address bar exactly as a fresh claim's does.
    expect(window.location.pathname).toBe("/connect/server/request/scr_1");
    expect(window.location.href).not.toContain("spent-token");
  });

  it("refuses to resume a link the cookie no longer belongs to", async () => {
    // Claimed link A, then link B: the cookie has one name, so it now
    // describes B. Reopening A must NOT quietly hand the user B's server —
    // A's session is genuinely gone, and saying so is the honest answer.
    const calls = mockApi({
      "/claim": () =>
        new Response(
          JSON.stringify({
            message: "Connection request not found",
            details: { reason: "REQUEST_NOT_FOUND" },
          }),
          { status: 404 },
        ),
      "/state": () => stateBody({ requestId: "scr_2" }),
    });
    rememberClaimedHandoff("token-a", "scr_1");
    rememberClaimedHandoff("token-b", "scr_2");
    goTo("/connect/server/token-a");

    render(<ServerConnectionHandoff />);

    expect(
      await screen.findByText("This link was opened somewhere else"),
    ).toBeInTheDocument();
    // Not swapped onto the other request behind the same URL.
    expect(window.location.pathname).not.toContain("scr_2");
    expect(calls.some((call) => call.path === "/state")).toBe(false);
  });

  it("still reports a spent link in a browser that never claimed it", async () => {
    // No record for this token — someone else's browser, or a fresh one. The
    // cookie is not asked about at all, because nothing here can show the link
    // was ever this browser's.
    const calls = mockApi({
      "/claim": () =>
        new Response(
          JSON.stringify({
            message: "Connection request not found",
            details: { reason: "REQUEST_NOT_FOUND" },
          }),
          { status: 404 },
        ),
      "/state": () => stateBody(),
    });
    goTo("/connect/server/someone-elses-token");

    render(<ServerConnectionHandoff />);

    expect(
      await screen.findByText("This link was opened somewhere else"),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.path === "/state")).toBe(false);
  });

  it("still reports a spent link in a browser that has no cookie", async () => {
    mockApi({
      "/claim": () =>
        new Response(
          JSON.stringify({
            message: "Connection request not found",
            details: { reason: "REQUEST_NOT_FOUND" },
          }),
          { status: 404 },
        ),
      // This browser claimed the link, but the cookie has since lapsed — an
      // hour passed, or site data was cleared.
      "/state": () =>
        new Response(JSON.stringify({ message: "Not authorized" }), {
          status: 401,
        }),
    });
    rememberClaimedHandoff("spent-token", "scr_1");
    goTo("/connect/server/spent-token");

    render(<ServerConnectionHandoff />);

    expect(
      await screen.findByText("This link was opened somewhere else"),
    ).toBeInTheDocument();
  });

  it("keeps the accurate message for an expired link", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              message: "That authorization link has expired.",
              details: { reason: "REQUEST_EXPIRED" },
            }),
            { status: 404 },
          ),
      ),
    );
    goTo("/connect/server/expired-token");

    render(<ServerConnectionHandoff />);

    expect(
      await screen.findByText("This link cannot be used"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("That authorization link has expired."),
    ).toBeInTheDocument();
    // A failed claim does not leave its token in the address bar for as long
    // as the error screen stays up.
    expect(window.location.pathname).toBe("/connect/server");
    expect(window.location.href).not.toContain("expired-token");
  });

  it("takes a spent token out of the address bar too", async () => {
    mockApi({
      "/claim": () =>
        new Response(
          JSON.stringify({
            message: "Connection request not found",
            details: { reason: "REQUEST_NOT_FOUND" },
          }),
          { status: 404 },
        ),
    });
    goTo("/connect/server/someone-elses-token");

    render(<ServerConnectionHandoff />);
    await screen.findByText("This link was opened somewhere else");

    expect(window.location.pathname).toBe("/connect/server");
    expect(window.location.href).not.toContain("someone-elses-token");
  });

  it("keeps a link whose claim got no answer, and retries it in place", async () => {
    // A 5xx says nothing about the link: the token may well be unspent. The
    // page keeps it — in the address bar too, so a reload retries — and
    // offers Retry rather than a dead end.
    let attempts = 0;
    const calls = mockApi({
      "/claim": () => {
        attempts += 1;
        return attempts === 1
          ? new Response(JSON.stringify({ message: "Upstream exploded" }), {
              status: 503,
            })
          : { requestId: "scr_1", status: "awaiting_project" };
      },
      "/state": () => stateBody(),
    });
    goTo("/connect/server/handoff-token-abc");

    render(<ServerConnectionHandoff />);
    expect(
      await screen.findByText("This link could not be opened yet"),
    ).toBeInTheDocument();
    expect(screen.queryByText("This link cannot be used")).toBeNull();
    expect(window.location.pathname).toBe("/connect/server/handoff-token-abc");

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await screen.findByText("Personal");

    const claims = calls.filter((call) => call.path === "/claim");
    expect(claims).toHaveLength(2);
    expect(claims[1]?.body).toEqual({ handoffToken: "handoff-token-abc" });
    expect(window.location.pathname).toBe("/connect/server/request/scr_1");
    expect(window.location.href).not.toContain("handoff-token-abc");
  });

  it("treats a network failure as no answer, and a later refusal as final", async () => {
    let attempts = 0;
    mockApi({
      "/claim": () => {
        attempts += 1;
        if (attempts === 1) throw new TypeError("Failed to fetch");
        return new Response(
          JSON.stringify({
            message: "That authorization link has expired.",
            details: { reason: "REQUEST_EXPIRED" },
          }),
          { status: 404 },
        );
      },
    });
    goTo("/connect/server/handoff-token-abc");

    render(<ServerConnectionHandoff />);
    await screen.findByText("This link could not be opened yet");
    expect(screen.getByText("Failed to fetch")).toBeInTheDocument();
    expect(window.location.href).toContain("handoff-token-abc");

    // The retry gets an answer about the link this time: it is refused, so
    // the token leaves the address bar and nothing offers to try again.
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByText("This link cannot be used"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("That authorization link has expired."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(window.location.pathname).toBe("/connect/server");
    expect(window.location.href).not.toContain("handoff-token-abc");
  });
});

describe("what the page shows", () => {
  it("renders only the redacted url, never an operational one", async () => {
    // `serverUrl` is NOT part of the handoff payload — the backend deliberately
    // sends `displayUrl` instead, because a keyed endpoint's query IS the
    // credential. Feeding one in anyway is the regression this guards: if
    // someone widens the state interface and renders it, the secret appears on
    // screen and nothing else would notice.
    mockApi({
      "/state": () =>
        stateBody({
          serverUrl: "https://target.example.com/mcp?key=sk-live-99",
        }),
    });
    goTo("/connect/server/request/scr_1");

    const { container } = render(<ServerConnectionHandoff />);
    await screen.findByText("Personal");

    expect(
      screen.getByText("https://target.example.com/mcp?key=REDACTED"),
    ).toBeInTheDocument();
    expect(container.textContent).toContain("Query values are hidden");
    expect(container.textContent).not.toContain("sk-live-99");
  });

  it("offers a retry when the backend says the failure may clear", async () => {
    mockApi({
      "/state": () =>
        stateBody({
          status: "failed",
          errorMessage: "That server was unreachable.",
          errorRetryable: true,
        }),
    });
    goTo("/connect/server/request/scr_1");

    const { container } = render(<ServerConnectionHandoff />);
    await screen.findByText("That server was unreachable.");

    expect(container.textContent).toContain("may work");
  });

  it("withholds it when the backend says the failure will not", async () => {
    mockApi({
      "/state": () =>
        stateBody({
          status: "failed",
          errorMessage: "That address is not allowed.",
          errorRetryable: false,
        }),
    });
    goTo("/connect/server/request/scr_1");

    const { container } = render(<ServerConnectionHandoff />);
    await screen.findByText("That address is not allowed.");

    // `errorRetryable` is the backend's judgement, and both directions have to
    // be pinned: a page that always shows the hint, or never does, passes a
    // one-sided test either way.
    expect(container.textContent).not.toContain("may work");
  });

  it("shows the cancelled state without a call it cannot authenticate", async () => {
    const calls = mockApi({
      "/state": () => stateBody(),
      "/cancel": () => ({ status: "cancelled" }),
    });
    goTo("/connect/server/request/scr_1");

    render(<ServerConnectionHandoff />);
    fireEvent.click(await screen.findByText("Cancel this request"));

    await waitFor(() =>
      expect(screen.queryByText("Cancel this request")).not.toBeInTheDocument(),
    );
    // `/cancel` clears the continuation cookie — that is the point. A follow-up
    // `/state` would have nothing to authenticate with, come back 401, and show
    // an error for an action that worked.
    expect(calls.filter((c) => c.path === "/state")).toHaveLength(1);
  });
});

it("reviews the account and project, then continues to the provider in one action", async () => {
  authkit.user = { email: "owner@mcpjam.com" };
  let selected = false;
  const calls = mockApi({
    "/state": () =>
      stateBody({
        status: selected ? "awaiting_authorization" : "awaiting_project",
        projects: selected ? [] : [{ id: "proj_1", name: "Research" }],
      }),
    "/select-project": () => {
      selected = true;
      return {};
    },
    "/authorize": () =>
      new Response(JSON.stringify({ message: "Try again." }), { status: 503 }),
  });
  goTo("/connect/server/request/scr_1");
  try {
    render(<ServerConnectionHandoff />);
    const project = await screen.findByRole("radio", { name: "Research" });
    const confirm = screen.getByRole("button", {
      name: "Continue to Target",
      exact: true,
    });
    expect(
      screen.getByRole("heading", { name: "Choose a project" }),
    ).toBeInTheDocument();
    expect(confirm).toBeDisabled();
    expect(screen.getByText("owner@mcpjam.com").closest("p")).toHaveTextContent(
      "Save Target in MCPJam. Signed in as owner@mcpjam.com.",
    );
    expect(screen.getByText("target.example.com")).toBeVisible();
    expect(screen.getByText(/If authorization is needed/)).toBeVisible();
    expect(
      screen.getByText("Connection details").closest("details"),
    ).not.toHaveAttribute("open");
    fireEvent.click(project);
    expect(project).toBeChecked();
    expect(confirm).toBeEnabled();
    expect(calls.some((entry) => entry.path === "/select-project")).toBe(false);
    expect(calls.some((entry) => entry.path === "/authorize")).toBe(false);
    fireEvent.click(confirm);
    await screen.findByText("Try again.");
    expect(screen.getByText("owner@mcpjam.com")).toBeInTheDocument();
    expect(screen.getByText("Research")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Authorize Target" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Review and approve access on the server/),
    ).toBeInTheDocument();
    expect(calls.filter((entry) => entry.path === "/authorize")).toHaveLength(
      1,
    );
    expect(
      calls.find((entry) => entry.path === "/select-project")?.body,
    ).toEqual({
      projectId: "proj_1",
    });
  } finally {
    authkit.user = null;
  }
});

describe("polling", () => {
  /**
   * Advance fake timers INSIDE `act`.
   *
   * Without it React never flushes the state update that the poll effect
   * depends on, so no interval is ever created — and a "does not poll" test
   * passes without exercising anything. Both cases below have to share this,
   * or the negative one proves nothing.
   */
  async function tick(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it("stops asking on a status only the user can advance", async () => {
    vi.useFakeTimers();
    try {
      const calls = mockApi({ "/state": () => stateBody() });
      goTo("/connect/server/request/scr_1");

      render(<ServerConnectionHandoff />);
      await tick(0);
      expect(calls.filter((c) => c.path === "/state")).toHaveLength(1);
      expect(screen.getByText("Personal")).toBeInTheDocument();

      await tick(10_000);

      // `awaiting_project` waits on a click, not on a worker. Polling through
      // it would put a spinner over the only control that can move it.
      expect(calls.filter((c) => c.path === "/state")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps asking while a worker owns the step", async () => {
    vi.useFakeTimers();
    try {
      const calls = mockApi({
        "/state": () => stateBody({ status: "validating" }),
      });
      goTo("/connect/server/request/scr_1");

      render(<ServerConnectionHandoff />);
      await tick(0);
      expect(screen.getByText("Verifying the connection…")).toBeInTheDocument();

      await tick(6_000);

      expect(
        calls.filter((c) => c.path === "/state").length,
      ).toBeGreaterThanOrEqual(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("returning from the authorization server", () => {
  it("posts the callback and clears the marker", async () => {
    const calls = mockApi({
      "/authorize/complete": () => ({
        requestId: "scr_1",
        status: "validating",
      }),
      "/state": () => stateBody({ status: "validating" }),
    });
    rememberPendingAuthorization("scr_1", AUTH_URL);
    goTo("/oauth/callback", "?code=auth-code&state=st&iss=https://as.example");

    render(<ServerConnectionHandoff />);

    await waitFor(() =>
      expect(
        calls.find((call) => call.path === "/authorize/complete"),
      ).toBeDefined(),
    );
    expect(calls.find((c) => c.path === "/authorize/complete")?.body).toEqual({
      state: "st",
      code: "auth-code",
      iss: "https://as.example",
      errorDescription: undefined,
      error: undefined,
    });
    // A marker that survived would claim the next unrelated `/oauth/callback`
    // in this tab — including one belonging to the Inspector's own OAuth flow.
    expect(readPendingAuthorization()).toBeNull();
    await waitFor(() =>
      expect(window.location.pathname).toBe("/connect/server/request/scr_1"),
    );
  });

  it("reads the answer from the inbox once main.tsx has scrubbed the URL, and consumes it", async () => {
    const calls = mockApi({
      "/authorize/complete": () => ({
        requestId: "scr_1",
        status: "validating",
      }),
      "/state": () => stateBody({ status: "validating" }),
    });
    rememberPendingAuthorization("scr_1", AUTH_URL);
    goTo("/oauth/callback", "?code=auth-code&state=st");
    captureOAuthCallbackFromUrl();
    expect(window.location.search).toBe("?oauth_pending=1");

    render(<ServerConnectionHandoff />);

    await waitFor(() =>
      expect(window.location.pathname).toBe("/connect/server/request/scr_1"),
    );
    expect(calls.find((c) => c.path === "/authorize/complete")?.body).toEqual({
      state: "st",
      code: "auth-code",
      iss: undefined,
      errorDescription: undefined,
      error: undefined,
    });
    // The code was never written to storage.
    expect(
      Array.from({ length: sessionStorage.length }, (_, i) =>
        sessionStorage.getItem(sessionStorage.key(i) ?? ""),
      ).join("\n"),
    ).not.toContain("auth-code");
  });

  it("keeps the inbox's answer when completing fails, so a reload can retry", async () => {
    mockApi({
      "/authorize/complete": () =>
        new Response(JSON.stringify({ message: "Try again" }), {
          status: 503,
        }),
    });
    rememberPendingAuthorization("scr_1", AUTH_URL);
    goTo("/oauth/callback", "?code=auth-code&state=st");
    captureOAuthCallbackFromUrl();

    render(<ServerConnectionHandoff />);
    await screen.findByText("Try again");

    expect(window.location.pathname).toBe("/oauth/callback");
    expect(readOAuthCallbackParams()?.get("code")).toBe("auth-code");
    expect(readPendingAuthorization()).not.toBeNull();
  });

  it("retries a failed completion in place, with the answer still in memory", async () => {
    let attempts = 0;
    const calls = mockApi({
      "/authorize/complete": () => {
        attempts += 1;
        return attempts === 1
          ? new Response(JSON.stringify({ message: "Upstream hiccup" }), {
              status: 503,
            })
          : { requestId: "scr_1", status: "validating" };
      },
      "/state": () => stateBody({ status: "validating" }),
    });
    rememberPendingAuthorization("scr_1", AUTH_URL);
    goTo("/oauth/callback", "?code=auth-code&state=st");
    captureOAuthCallbackFromUrl();

    render(<ServerConnectionHandoff />);
    const retry = await screen.findByRole("button", { name: "Retry" });
    fireEvent.click(retry);

    await waitFor(() =>
      expect(window.location.pathname).toBe("/connect/server/request/scr_1"),
    );
    const completions = calls.filter((c) => c.path === "/authorize/complete");
    expect(completions).toHaveLength(2);
    expect(completions[1]?.body).toEqual(completions[0]?.body);
    expect(readOAuthCallbackParams()).toBeNull();
    expect(readPendingAuthorization()).toBeNull();
  });

  it("carries a denial through as an ordinary answer", async () => {
    const calls = mockApi({
      "/authorize/complete": () => ({
        requestId: "scr_1",
        status: "awaiting_authorization",
      }),
      "/state": () => stateBody({ status: "awaiting_authorization" }),
    });
    rememberPendingAuthorization("scr_1", AUTH_URL);
    goTo(
      "/oauth/callback",
      "?error=access_denied&error_description=User+declined&state=st",
    );

    render(<ServerConnectionHandoff />);

    // Declining consent leaves the request alive with attempts remaining, so
    // the page comes back offering the button rather than an error.
    expect(await screen.findByText("Continue to Target")).toBeInTheDocument();
    expect(calls.find((c) => c.path === "/authorize/complete")?.body).toEqual({
      state: "st",
      code: undefined,
      iss: undefined,
      error: "access_denied",
      errorDescription: "User declined",
    });
  });
});

describe("proving who the visitor is", () => {
  /**
   * The claim is the ONLY call that carries identity, and it has to: the
   * backend refuses an account-owned link to anyone but its owner, and this
   * page used to send no credential at all. The check therefore compared
   * "nobody" against an owner and refused every account-owned link, which made
   * the whole OAuth path unusable for signed-in users.
   */
  function mockWithHeaders() {
    const seen: Array<{ url: string; auth: string | null }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(
          (init?.headers ?? undefined) as HeadersInit | undefined,
        );
        seen.push({ url, auth: headers.get("authorization") });
        const path = url.replace("/api/web/server-connections", "");
        if (path === "/claim") {
          return new Response(
            JSON.stringify({ requestId: "scr_1", status: "awaiting_project" }),
            { status: 200 },
          );
        }
        if (path === "/state") {
          return new Response(JSON.stringify(stateBody()), { status: 200 });
        }
        return new Response(JSON.stringify({ message: "unhandled" }), {
          status: 500,
        });
      }),
    );
    return seen;
  }

  it("sends the signed-in visitor's token, so the owner can claim their own link", async () => {
    authkit.getAccessToken.mockResolvedValueOnce("access-token-value");
    const seen = mockWithHeaders();
    goTo("/connect/server/handoff-token-abc");

    render(<ServerConnectionHandoff />);
    await screen.findByText("Personal");

    const claim = seen.find((entry) => entry.url.endsWith("/claim"));
    expect(claim?.auth).toBe("Bearer access-token-value");
  });

  it("WAITS for AuthKit before claiming, so a signed-in owner is not told to sign in", async () => {
    // The bug this pins, and it looped rather than merely failing.
    //
    // `AuthKitProvider` swaps `getAccessToken` when its client finishes
    // initializing; before that it is `() => Promise.reject(LoginRequiredError)`.
    // Claiming during that window sent no bearer, so the backend saw an
    // anonymous caller and refused SIGN_IN_REQUIRED — and signing in returns
    // instantly for someone who already has a session, landing back on the same
    // URL to lose the same race again. Every cold load of a handoff link is the
    // case that loses it.
    authkit.isLoading = true;
    authkit.getAccessToken.mockRejectedValue(new Error("Login required"));
    const seen = mockWithHeaders();
    goTo("/connect/server/handoff-token-abc");

    const view = render(<ServerConnectionHandoff />);
    // Nothing claimed yet: the page has no identity to claim WITH.
    await act(async () => {
      await Promise.resolve();
    });
    expect(seen.some((entry) => entry.url.endsWith("/claim"))).toBe(false);

    // AuthKit finishes; now the token is real and the claim carries it.
    authkit.isLoading = false;
    authkit.getAccessToken.mockReset();
    authkit.getAccessToken.mockResolvedValue("access-token-value");
    view.rerender(<ServerConnectionHandoff />);
    await screen.findByText("Personal");

    const claim = seen.find((entry) => entry.url.endsWith("/claim"));
    expect(claim?.auth).toBe("Bearer access-token-value");
  });

  it("still claims when the session refresh throws, so guests keep working", async () => {
    // Possession of the single-use token remains the capability for a
    // guest-owned request; a failed exchange must never block that.
    authkit.getAccessToken.mockRejectedValueOnce(new Error("no session"));
    const seen = mockWithHeaders();
    goTo("/connect/server/handoff-token-abc");

    render(<ServerConnectionHandoff />);
    await screen.findByText("Personal");

    const claim = seen.find((entry) => entry.url.endsWith("/claim"));
    expect(claim).toBeDefined();
    expect(claim?.auth).toBeNull();
  });

  it("still claims when there is no session at all", async () => {
    authkit.getAccessToken.mockResolvedValueOnce(undefined);
    const seen = mockWithHeaders();
    goTo("/connect/server/handoff-token-abc");

    render(<ServerConnectionHandoff />);
    await screen.findByText("Personal");

    expect(seen.find((entry) => entry.url.endsWith("/claim"))?.auth).toBeNull();
  });
});

/**
 * A claim refused because of WHO is asking.
 *
 * This is the one failure on this page the user can act on, and it used to
 * render as a dead end reading "This authorization link belongs to a different
 * account" — for signed-out visitors too, for whom it was simply false. What
 * is pinned here is that each reason gets the action that resolves IT, and
 * that both screens say the link survives, because it does.
 */
function refuseClaim(details: unknown, message = "Refused.") {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({ message, details }), { status: 403 }),
    ),
  );
}

describe("a refused claim", () => {
  afterEach(() => {
    authkit.user = null;
  });

  it("offers MCPJam sign-in without exposing server details", async () => {
    refuseClaim({ reason: "sign-in-required" });
    goTo("/connect/server/handoff-token-abc");

    render(<ServerConnectionHandoff />);
    await screen.findByText("Sign in to finish connecting");

    // NOT "belongs to a different account" — that was the false half of the
    // old single message, and it is what sent people looking for a problem
    // they did not have.
    expect(screen.queryByText(/different account/i)).toBeNull();
    expect(screen.queryByText(/still valid/i)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Sign in to MCPJam" }),
    ).toBeTruthy();
    expect(screen.getByRole("img", { name: "MCPJam" })).toBeInTheDocument();
    expect(
      screen.getByText("Signing in only verifies your MCPJam account."),
    ).toBeInTheDocument();
    expect(screen.queryByText("Target")).not.toBeInTheDocument();
    // The link survives, but not in the address bar: the page holds it.
    expect(window.location.pathname).toBe("/connect/server");
    expect(window.location.href).not.toContain("handoff-token-abc");
  });

  it("names both accounts on a real mismatch", async () => {
    authkit.user = { email: "someone@gmail.com" };
    refuseClaim({ reason: "account-mismatch", ownerHint: "m•••@mcpjam.com" });
    goTo("/connect/server/handoff-token-abc");

    render(<ServerConnectionHandoff />);
    await screen.findByText("This link belongs to a different account");

    // Which account you ARE and which one you NEED. Neither was on screen
    // before, which is what made this unactionable.
    expect(screen.getByText("someone@gmail.com")).toBeTruthy();
    expect(screen.getByText(/m•••@mcpjam\.com/)).toBeTruthy();
    // The CLI is where these links come from, and an agent driving it cannot
    // see which account it is acting as.
    expect(screen.getByText(/mcpjam whoami/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Switch account" })).toBeTruthy();
  });

  it("still reads without an owner hint", async () => {
    refuseClaim({ reason: "account-mismatch" });
    goTo("/connect/server/handoff-token-abc");

    render(<ServerConnectionHandoff />);
    await screen.findByText("This link belongs to a different account");

    // A guest-owned request, or an account with no address on file. The
    // sentence has to survive the missing half rather than print `undefined`.
    expect(screen.queryByText(/undefined/)).toBeNull();
    expect(screen.getByText(/a different MCPJam account/)).toBeTruthy();
  });

  it("sends the sign-in back to this link, carrying only a nonce", async () => {
    refuseClaim({ reason: "sign-in-required" });
    goTo("/connect/server/handoff-token-abc");

    render(<ServerConnectionHandoff />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign in to MCPJam" }),
    );

    await waitFor(() => expect(authkit.signIn).toHaveBeenCalled());
    const state = authkit.signIn.mock.calls[0]?.[0]?.state as
      | Record<string, unknown>
      | undefined;
    const nonce = state?.mcpjamHandoffReturn;
    expect(typeof nonce).toBe("string");
    // AuthKit round-trips `state` through WorkOS, into a redirect URL and this
    // browser's history. The handoff token must be in none of those.
    expect(JSON.stringify(state)).not.toContain("handoff-token-abc");
    // The path itself stayed in same-origin storage.
    expect(takeHandoffSignInReturn(nonce, window.location.origin)).toBe(
      "/connect/server/handoff-token-abc",
    );
  });

  it("falls back to plain prose when the backend sent no reason", async () => {
    // A backend that predates the split answers a wrong-account claim with a
    // bare FORBIDDEN. Guessing a reason would offer a signed-out visitor the
    // switch-accounts flow.
    refuseClaim(undefined, "This link cannot be used right now.");
    goTo("/connect/server/handoff-token-abc");

    render(<ServerConnectionHandoff />);
    await screen.findByText("This link cannot be used");

    expect(
      screen.getByText("This link cannot be used right now."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Sign in to MCPJam" }),
    ).toBeNull();
  });
});

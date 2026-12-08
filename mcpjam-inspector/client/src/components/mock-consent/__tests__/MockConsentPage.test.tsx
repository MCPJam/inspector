import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ConsentRefusal, ConsentRequest } from "../consent-api";
import { MockConsentPage } from "../MockConsentPage";

const auth = vi.hoisted(() => ({
  user: { email: "ada@example.com" } as { email: string } | null,
  signIn: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("@/hooks/use-inspector-auth", () => ({
  useInspectorAuth: () => ({
    getAccessToken: async () => (auth.user ? "workos-token" : undefined),
    isLoading: false,
    signIn: auth.signIn,
    signOut: auth.signOut,
    user: auth.user,
  }),
}));

const WORK = {
  connectionId: "conn_work",
  name: "Work",
  isDefault: true,
  needsReauth: false,
};
const PERSONAL = {
  connectionId: "conn_personal",
  name: "Personal",
  isDefault: false,
  needsReauth: false,
};

const BASE: ConsentRequest = {
  client: {
    name: "ChatGPT",
    clientId: "https://chatgpt.com/oauth/client.json",
    registration: "metadata_document",
  },
  redirectUri: "https://chatgpt.com/connector_platform_oauth_redirect",
  mock: { name: "Acme Orders mock", realServerName: "Acme Orders" },
  scopes: [
    { scope: "orders:read", description: "See your orders", granted: false },
  ],
  identities: [
    { id: "ti_ada", name: "Ada", email: "ada@example.test" },
    { id: "ti_grace", name: "Grace", email: "grace@example.test" },
  ],
  testUser: { email: "test-user-4k2x9q7m3b1n@example.com" },
  currentIdentityId: null,
  liveCalls: null,
};

type Answer = { status: number; body: unknown };
let calls: Array<{ url: string; init: RequestInit }>;
let answers: { read: Answer; decide: Answer };
const assign = vi.fn();

function serve(read: Partial<ConsentRequest> | Answer, decide?: Answer) {
  answers = {
    read:
      "status" in read
        ? (read as Answer)
        : { status: 200, body: { ...BASE, ...read } },
    decide: decide ?? {
      status: 200,
      body: {
        redirectTo:
          "https://chatgpt.com/connector_platform_oauth_redirect?code=c1",
      },
    },
  };
}

function refused(status: number, details: ConsentRefusal): Answer {
  return { status, body: { code: "FORBIDDEN", message: "Refused", details } };
}

beforeEach(() => {
  auth.user = { email: "ada@example.com" };
  calls = [];
  serve({});
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), init });
      const answer = init.method === "POST" ? answers.decide : answers.read;
      return new Response(JSON.stringify(answer.body), {
        status: answer.status,
      });
    }),
  );
  setLocation("?mock=mock_1&request=req_1");
});

const originalLocation = window.location;
function setLocation(search: string) {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      pathname: "/mock-consent",
      search,
      origin: "https://app.mcpjam.test",
      assign,
    },
  });
}

afterEach(() => {
  Object.defineProperty(window, "location", {
    configurable: true,
    value: originalLocation,
  });
  vi.unstubAllGlobals();
  assign.mockReset();
  auth.signIn.mockReset();
});

async function openPage() {
  render(<MockConsentPage />);
  await waitFor(() =>
    expect(
      screen.queryByText("Opening this sign-in request…"),
    ).not.toBeInTheDocument(),
  );
  return screen.getByRole("heading", { level: 1 });
}

function decisionBody() {
  const post = calls.find((call) => call.init.method === "POST");
  return post ? JSON.parse(String(post.init.body)) : null;
}

describe("MockConsentPage", () => {
  it("reads the request with the person's bearer and names the client and destination", async () => {
    expect(await openPage()).toHaveTextContent(
      "Allow ChatGPT access to Acme Orders mock?",
    );
    expect(calls[0].url).toBe(
      "/api/web/mock-auth/mock_1/consent?request=req_1",
    );
    expect(new Headers(calls[0].init.headers).get("authorization")).toBe(
      "Bearer workos-token",
    );
    expect(
      screen.getByText("chatgpt.com", { selector: "dd" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Client details from/)).toHaveTextContent(
      "chatgpt.com",
    );
    expect(screen.getByText("See your orders")).toBeInTheDocument();
    expect(screen.queryByText(/registered itself/)).not.toBeInTheDocument();
    expect(
      screen.queryByText("Live calls to Acme Orders"),
    ).not.toBeInTheDocument();
  });

  it("says a dynamically registered client's name isn't verified", async () => {
    serve({
      client: { name: "Claude", clientId: "mcpc_1", registration: "dynamic" },
    });
    await openPage();
    expect(
      screen.getByText(
        "This client registered itself, so its name isn't verified.",
      ),
    ).toBeInTheDocument();
  });

  it("warns when the code goes to this computer", async () => {
    serve({ redirectUri: "http://localhost:33418/callback" });
    await openPage();
    expect(
      screen.getByText("Code goes to an app on this computer."),
    ).toBeInTheDocument();
  });

  it("offers the built-in Test user last, and only it when the project has no identities", async () => {
    serve({ identities: [] });
    await openPage();
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(1);
    expect(radios[0]).toHaveAccessibleName("Test user");
    expect(radios[0]).toBeChecked();
    expect(screen.getByText("Built in")).toBeInTheDocument();
    expect(screen.getByText(/no test identities yet/)).toBeInTheDocument();
  });

  it("marks a step-up and keeps the current identity", async () => {
    serve({
      currentIdentityId: "ti_grace",
      scopes: [
        { scope: "orders:read", description: "See your orders", granted: true },
        {
          scope: "orders:write",
          description: "Cancel your orders",
          granted: false,
        },
      ],
    });
    expect(await openPage()).toHaveTextContent("Allow ChatGPT more access");
    expect(screen.getByRole("radio", { name: "Grace" })).toBeChecked();
    expect(screen.getByText("New")).toBeInTheDocument();
    expect(screen.getByText("Already allowed")).toBeInTheDocument();
  });

  describe("Live calls", () => {
    const live = (
      account: NonNullable<ConsentRequest["liveCalls"]>["account"],
    ) => ({
      liveCalls: { serverName: "Acme Orders", account },
    });

    it("names your one account", async () => {
      serve(live({ kind: "accounts", accounts: [WORK] }));
      await openPage();
      const section = screen.getByRole("region", {
        name: "Live calls to Acme Orders",
      });
      expect(within(section).getByText("Work")).toBeInTheDocument();
      expect(within(section).getByText("Your account")).toBeInTheDocument();
    });

    it("tags your one account when it needs reconnecting", async () => {
      serve(
        live({ kind: "accounts", accounts: [{ ...WORK, needsReauth: true }] }),
      );
      await openPage();
      expect(screen.getByText("Needs reconnect")).toBeInTheDocument();
    });

    it("preselects your default among several accounts", async () => {
      serve(live({ kind: "accounts", accounts: [PERSONAL, WORK] }));
      await openPage();
      expect(
        screen.getByRole("button", { name: "Acme Orders account: Work" }),
      ).toHaveTextContent("Work (default)");
    });

    it("names the project's shared account", async () => {
      serve(live({ kind: "shared", name: "QA team" }));
      await openPage();
      expect(screen.getByText("QA team")).toBeInTheDocument();
      expect(
        screen.getByText("The project's shared account"),
      ).toBeInTheDocument();
    });

    it("names the project's saved credentials", async () => {
      serve(live({ kind: "saved_credentials" }));
      await openPage();
      expect(
        screen.getByText("The project's saved credentials for Acme Orders"),
      ).toBeInTheDocument();
    });

    it("says the real server needs no sign-in", async () => {
      serve(live({ kind: "none" }));
      await openPage();
      expect(
        screen.getByText("No credentials. Acme Orders needs no sign-in."),
      ).toBeInTheDocument();
    });

    it("warns about no account and keeps Allow enabled", async () => {
      serve(live({ kind: "accounts", accounts: [] }));
      await openPage();
      expect(
        screen.getByText(/You have no Acme Orders account in this project/),
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Allow" })).toBeEnabled();
      await userEvent.click(screen.getByRole("button", { name: "Allow" }));
      await waitFor(() => expect(assign).toHaveBeenCalled());
      expect(decisionBody()).not.toHaveProperty("realAccountId");
    });

    it("allows with the account you chose and goes to the client", async () => {
      serve(live({ kind: "accounts", accounts: [WORK, PERSONAL] }));
      await openPage();
      await userEvent.click(screen.getByRole("radio", { name: "Grace" }));
      await userEvent.click(
        screen.getByRole("button", { name: /Acme Orders account/ }),
      );
      await userEvent.click(
        await screen.findByRole("menuitemradio", { name: /Personal/ }),
      );
      await userEvent.click(screen.getByRole("button", { name: "Allow" }));
      await waitFor(() =>
        expect(assign).toHaveBeenCalledWith(
          "https://chatgpt.com/connector_platform_oauth_redirect?code=c1",
        ),
      );
      const post = calls.find((call) => call.init.method === "POST")!;
      expect(post.url).toBe("/api/web/mock-auth/mock_1/consent");
      expect(new Headers(post.init.headers).get("authorization")).toBe(
        "Bearer workos-token",
      );
      expect(decisionBody()).toEqual({
        request: "req_1",
        decision: "allow",
        identity: "ti_grace",
        realAccountId: "conn_personal",
      });
    });

    it("allows with the default account when you keep it", async () => {
      serve(live({ kind: "accounts", accounts: [PERSONAL, WORK] }));
      await openPage();
      await userEvent.click(screen.getByRole("button", { name: "Allow" }));
      await waitFor(() => expect(assign).toHaveBeenCalled());
      expect(decisionBody()).toMatchObject({
        identity: "ti_ada",
        realAccountId: "conn_work",
      });
    });
  });

  it("denies and goes back to the client", async () => {
    serve(
      {},
      {
        status: 200,
        body: { redirectTo: "https://chatgpt.com/cb?error=access_denied" },
      },
    );
    await openPage();
    await userEvent.click(screen.getByRole("radio", { name: "Test user" }));
    await userEvent.click(screen.getByRole("button", { name: "Deny" }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Denying…" })).toBeDisabled();
    expect(assign).toHaveBeenCalledWith(
      "https://chatgpt.com/cb?error=access_denied",
    );
    expect(decisionBody()).toEqual({
      request: "req_1",
      decision: "deny",
      identity: "test-user",
    });
  });

  it("keeps the form and offers Retry when the answer doesn't go through", async () => {
    serve({}, { status: 503, body: { message: "Unavailable" } });
    await openPage();
    await userEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(
      await screen.findByText("Couldn't send your answer. Try again."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Allow" })).toBeEnabled();
    expect(assign).not.toHaveBeenCalled();
  });

  it("never follows a redirect whose scheme the backend refuses", async () => {
    serve({}, { status: 200, body: { redirectTo: "javascript:alert(1)" } });
    await openPage();
    await userEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(
      await screen.findByText("Couldn't send your answer. Try again."),
    ).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it("follows a client's own scheme, such as cursor://", async () => {
    const redirectTo = "cursor://anysphere.cursor-mcp/oauth/callback?code=c1";
    serve({}, { status: 200, body: { redirectTo } });
    await openPage();
    await userEvent.click(screen.getByRole("button", { name: "Allow" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(redirectTo));
  });

  it("asks a signed-out visitor to sign in and remembers this page", async () => {
    auth.user = null;
    auth.signIn.mockResolvedValue(undefined);
    expect(await openPage()).toHaveTextContent("Sign in to MCPJam to continue");
    expect(calls).toHaveLength(0);
    await userEvent.click(
      screen.getByRole("button", { name: "Sign in to MCPJam" }),
    );
    expect(auth.signIn).toHaveBeenCalledWith({
      state: { mcpjamHandoffReturn: expect.any(String) },
    });
  });

  it.each<[string, Answer, string]>([
    [
      "a bad request",
      refused(404, { reason: "request_not_found" }),
      "This sign-in request wasn't found",
    ],
    [
      "an expired request",
      refused(410, { reason: "request_expired", clientName: "Claude" }),
      "This sign-in request expired",
    ],
    [
      "a flow started in another browser",
      refused(403, { reason: "browser_mismatch" }),
      "Finish sign-in in the browser that started it",
    ],
    [
      "an unreadable client document",
      refused(502, {
        reason: "client_document_unreadable",
        clientName: "Claude",
        clientDocument: { host: "claude.ai", problem: "timeout" },
      }),
      "Couldn't read Claude's client details",
    ],
  ])("shows %s without a way to send a code", async (_, answer, title) => {
    serve(answer);
    expect(await openPage()).toHaveTextContent(title);
    expect(
      screen.queryByRole("button", { name: "Allow" }),
    ).not.toBeInTheDocument();
  });

  it("names the client document's host and what went wrong", async () => {
    serve(
      refused(502, {
        reason: "client_document_unreadable",
        clientDocument: { host: "claude.ai", problem: "too_large" },
      }),
    );
    await openPage();
    expect(
      screen.getByText(
        /The document at claude.ai is larger than 64 KB\. MCPJam sent no code\./,
      ),
    ).toBeInTheDocument();
  });

  it("asks the person to wait when the client document's host can't be reached", async () => {
    serve(
      refused(502, {
        reason: "client_document_unreadable",
        clientName: "Claude",
        clientDocument: { host: "claude.ai", problem: "unreachable" },
      }),
    );
    await openPage();
    expect(
      screen.getByText(
        /MCPJam couldn't connect to claude\.ai\. Wait a few minutes, then try again\. MCPJam sent no code\./,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Start sign-in again from Claude\./),
    ).toBeInTheDocument();
  });

  it("offers Switch account without project access", async () => {
    serve(refused(403, { reason: "no_project_access" }));
    expect(await openPage()).toHaveTextContent(
      "You don't have access to this mock",
    );
    expect(
      screen.getByText(/signed in as ada@example\.com/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Switch account" }),
    ).toBeEnabled();
  });

  it("asks for sign-in again when the backend refuses the bearer", async () => {
    serve({ status: 401, body: { code: "UNAUTHORIZED", message: "Sign in" } });
    expect(await openPage()).toHaveTextContent("Sign in to MCPJam to continue");
  });

  it("treats a link without its request as not found, without calling", async () => {
    setLocation("");
    expect(await openPage()).toHaveTextContent(
      "This sign-in request wasn't found",
    );
    expect(calls).toHaveLength(0);
  });

  it("offers Retry when the request can't be read", async () => {
    serve({ status: 500, body: { message: "Internal" } });
    await openPage();
    expect(
      await screen.findByText(
        "Couldn't load this sign-in request. Start sign-in again from the app.",
      ),
    ).toBeInTheDocument();
    serve({});
    await userEvent.click(screen.getByRole("button", { name: /Retry/ }));
    expect(
      await screen.findByRole("heading", {
        name: "Allow ChatGPT access to Acme Orders mock?",
      }),
    ).toBeInTheDocument();
  });
});

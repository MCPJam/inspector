/**
 * A target that refuses client registration (Dropbox's answer to any
 * non-loopback redirect) will refuse every time, so the page must stop offering
 * Continue and say what still works. A failure that may clear keeps the button.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ServerConnectionHandoff } from "../ServerConnectionHandoff";

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({
    user: null,
    isLoading: false,
    signIn: vi.fn(),
    signOut: vi.fn(),
    getAccessToken: async () => undefined,
  }),
}));

const STATE = {
  requestId: "scr_1",
  status: "awaiting_authorization",
  live: true,
  displayUrl: "https://mcp.dropbox.com/mcp",
  hasQuery: false,
  requestedName: "Dropbox",
  serverName: null,
  isGuestOwner: false,
  errorCode: null,
  errorMessage: null,
  errorRetryable: null,
  projects: [],
};

const DESCRIPTION =
  "Dynamic client registration is not supported. Only pre-registered MCP trusted partners are allowed.";

function refused() {
  return new Response(
    JSON.stringify({
      code: "OAUTH_REGISTRATION_REFUSED",
      message: "refused (long form for API callers)",
      details: {
        reason: "OAUTH_REGISTRATION_REFUSED",
        oauthError: "registration_not_supported",
        errorDescription: DESCRIPTION,
      },
    }),
    { status: 424 },
  );
}

function mockApi(authorize: () => Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace("/api/web/server-connections", "");
      if (path === "/authorize") return authorize();
      return new Response(JSON.stringify(STATE), { status: 200 });
    }),
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

async function pressContinue() {
  window.history.replaceState({}, "", "/connect/server/request/scr_1");
  render(<ServerConnectionHandoff />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Continue to Dropbox" }),
  );
}

it("replaces Continue with the server's reason and the fallbacks", async () => {
  mockApi(refused);

  await pressContinue();

  expect(
    await screen.findByText(
      "This server's sign-in provider won't register MCPJam",
    ),
  ).toBeInTheDocument();
  expect(screen.getByText(DESCRIPTION, { exact: false })).toBeInTheDocument();
  expect(screen.getByText("registration_not_supported")).toBeInTheDocument();
  expect(
    screen.getByText("mcpjam cloud server-accounts set"),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Continue to Dropbox" }),
  ).toBeNull();
});

it("keeps Continue after a failure that may clear", async () => {
  mockApi(
    () =>
      new Response(
        JSON.stringify({
          code: "SERVER_UNREACHABLE",
          message:
            "That server's authorization endpoint refused a client registration: down",
        }),
        { status: 502 },
      ),
  );

  await pressContinue();

  expect(
    await screen.findByText(
      "That server's authorization endpoint refused a client registration: down",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Continue to Dropbox" }),
  ).toBeEnabled();
});

it("shows the refusal when Continue was pressed before discovery finished", async () => {
  vi.useFakeTimers();
  let status = "awaiting_project";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace("/api/web/server-connections", "");
      if (path === "/create-project") {
        status = "discovering";
        return Response.json({});
      }
      if (path === "/authorize") return refused();
      return Response.json({ ...STATE, status });
    }),
  );
  window.history.replaceState({}, "", "/connect/server/request/scr_1");
  render(<ServerConnectionHandoff />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  fireEvent.click(
    screen.getByRole("button", {
      name: "Create a personal project and continue",
    }),
  );
  await act(() => vi.advanceTimersByTimeAsync(0));

  // The poll that sees discovery finish starts authorization on its own.
  status = "awaiting_authorization";
  await act(() => vi.advanceTimersByTimeAsync(2000));

  expect(
    screen.getByText("This server's sign-in provider won't register MCPJam"),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Continue to Dropbox" }),
  ).toBeNull();
  expect(
    screen.queryByText("refused (long form for API callers)"),
  ).not.toBeInTheDocument();
});

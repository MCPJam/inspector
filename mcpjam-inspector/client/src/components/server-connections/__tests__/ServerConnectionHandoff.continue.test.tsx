import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ServerConnectionHandoff } from "../ServerConnectionHandoff";

vi.mock("@/hooks/use-inspector-auth", () => ({
  useInspectorAuth: () => ({
    getAccessToken: async () => undefined,
    isLoading: false,
    signIn: vi.fn(),
    signOut: vi.fn(),
    user: { email: "owner@mcpjam.test" },
  }),
}));

function fixture(initialStatus = "awaiting_project", projects = true) {
  const api = {
    status: initialStatus,
    calls: [] as string[],
    selectionFails: false,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace("/api/web/server-connections", "");
      api.calls.push(path);
      if (path === "/select-project" || path === "/create-project") {
        if (api.selectionFails) {
          return new Response(
            JSON.stringify({ message: "Choose another project." }),
            { status: 403 },
          );
        }
        api.status = "discovering";
        return Response.json({});
      }
      if (path === "/authorize") {
        return new Response(
          JSON.stringify({ message: "Retry authorization." }),
          { status: 503 },
        );
      }
      if (path === "/cancel") {
        api.status = "canceled";
        return Response.json({ status: api.status });
      }
      return Response.json({
        requestId: "scr_continue",
        status: api.status,
        live: !["ready", "canceled"].includes(api.status),
        displayUrl: "https://mcp.notion.com/mcp?key=REDACTED",
        hasQuery: true,
        requestedName: "Notion",
        serverName: null,
        isGuestOwner: false,
        errorCode: null,
        errorMessage: null,
        errorRetryable: null,
        projects: projects ? [{ id: "project_1", name: "Research" }] : [],
      });
    }),
  );
  window.history.replaceState({}, "", "/connect/server/request/scr_continue");
  return api;
}

async function tick(ms = 0) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
});

describe("continuing from a project to the server", () => {
  it("renders the claimed request without URL.canParse on older Safari", async () => {
    const NativeURL = URL;
    vi.stubGlobal(
      "URL",
      function LegacyURL(url: string | URL, base?: string | URL) {
        return new NativeURL(url, base);
      },
    );
    expect(URL.canParse).toBeUndefined();
    fixture();
    render(<ServerConnectionHandoff />);
    expect(
      await screen.findByRole("heading", { name: "Choose a project" }),
    ).toBeVisible();
    expect(screen.getByAltText("Notion")).toBeVisible();
  });

  it("explains authorization before account context and puts optional details after actions", async () => {
    fixture();
    render(<ServerConnectionHandoff />);
    await screen.findByRole("heading", { name: "Choose a project" });
    expect(screen.queryByText("mcp.notion.com")).not.toBeInTheDocument();
    expect(screen.getByAltText("MCPJam")).toBeVisible();
    expect(screen.getByAltText("Notion")).toBeVisible();
    expect(screen.getByText(/key=REDACTED/)).not.toBeVisible();
    expect(screen.getByText(/If authorization is needed/)).toBeVisible();
    const cancel = screen.getByRole("button", { name: "Cancel this request" });
    expect(cancel).toHaveClass("text-destructive");
    expect(
      cancel.compareDocumentPosition(screen.getByText("Connection details")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen
        .getByText(/If authorization is needed/)
        .compareDocumentPosition(screen.getByText(/Signed in as/)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Continue to Notion" }),
    ).toHaveClass("font-medium", "text-base");
  });

  it("remembers the explicit Continue across discovery, without a Connect title flash", async () => {
    vi.useFakeTimers();
    const api = fixture();
    render(<ServerConnectionHandoff />);
    await tick();
    fireEvent.click(screen.getByRole("radio", { name: "Research" }));
    expect(api.calls).toEqual(["/state"]);
    fireEvent.click(screen.getByRole("button", { name: "Continue to Notion" }));
    await tick();
    expect(
      screen.getByRole("heading", { name: "Connecting Notion" }),
    ).toBeVisible();
    expect(api.calls).not.toContain("/authorize");
    api.status = "awaiting_authorization";
    await tick(2000);
    expect(api.calls.filter((path) => path === "/authorize")).toHaveLength(1);
    expect(screen.getByText("Retry authorization.")).toBeVisible();
    await tick(6000);
    expect(api.calls.filter((path) => path === "/authorize")).toHaveLength(1);
  });

  it("does not redirect a reopened request without a fresh explicit action", async () => {
    const api = fixture("awaiting_authorization");
    render(<ServerConnectionHandoff />);
    expect(
      await screen.findByRole("heading", { name: "Authorize Notion" }),
    ).toBeVisible();
    expect(api.calls).toEqual(["/state"]);
    fireEvent.click(screen.getByRole("button", { name: "Continue to Notion" }));
    expect(await screen.findByText("Retry authorization.")).toBeVisible();
    expect(api.calls.filter((path) => path === "/authorize")).toHaveLength(1);
  });

  it("does not authorize after a rejected project selection", async () => {
    const api = fixture();
    api.selectionFails = true;
    render(<ServerConnectionHandoff />);
    fireEvent.click(await screen.findByRole("radio", { name: "Research" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to Notion" }));
    expect(await screen.findByText("Choose another project.")).toBeVisible();
    expect(api.calls).not.toContain("/authorize");
    expect(
      screen.getByRole("button", { name: "Continue to Notion" }),
    ).toBeEnabled();
  });

  it("finishes public servers without authorization and shows a success check", async () => {
    vi.useFakeTimers();
    const api = fixture();
    render(<ServerConnectionHandoff />);
    await tick();
    fireEvent.click(screen.getByRole("radio", { name: "Research" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to Notion" }));
    await tick();
    api.status = "ready";
    await tick(2000);
    expect(
      screen.getByRole("heading", { name: "Notion is connected" }),
    ).toBeVisible();
    expect(screen.getByLabelText("Connected")).toHaveClass("text-success");
    expect(screen.queryByText("Connection details")).not.toBeInTheDocument();
    expect(
      screen
        .getByLabelText("Connected")
        .compareDocumentPosition(screen.getByAltText("MCPJam")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(api.calls).not.toContain("/authorize");
  });

  it("also continues explicitly when creating the first personal project", async () => {
    vi.useFakeTimers();
    const api = fixture("awaiting_project", false);
    render(<ServerConnectionHandoff />);
    await tick();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Create a personal project and continue",
      }),
    );
    await tick();
    expect(api.calls).toContain("/create-project");
    api.status = "awaiting_authorization";
    await tick(2000);
    expect(api.calls.filter((path) => path === "/authorize")).toHaveLength(1);
  });

  it("cancels a pending continuation before the provider handoff", async () => {
    vi.useFakeTimers();
    const api = fixture();
    render(<ServerConnectionHandoff />);
    await tick();
    fireEvent.click(screen.getByRole("radio", { name: "Research" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue to Notion" }));
    await tick();
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel this request" }),
    );
    await tick();
    expect(
      screen.getByRole("heading", { name: "Connection request ended" }),
    ).toBeVisible();
    api.status = "awaiting_authorization";
    await tick(6000);
    expect(api.calls).not.toContain("/authorize");
  });
});

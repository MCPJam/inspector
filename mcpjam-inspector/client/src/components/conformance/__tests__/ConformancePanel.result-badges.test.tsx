import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  mockRunTasks,
  createProtocolResult,
  createAppsResult,
  createTasksResult,
  createOAuthResult,
  setupSuccessfulRunMocks,
  clickRow,
  runToCompletion,
  suiteHeader,
  isCollapsed,
  createHttpServer,
  resetPanelTest,
} from "./conformance-panel-harness";
import { render, screen, fireEvent, within } from "@testing-library/react";
import type { MCPConformanceResult } from "@mcpjam/sdk";
import { ConformanceTab } from "../ConformanceTab";

beforeEach(resetPanelTest);

describe("ConformanceTab", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("turns checks a server refused for credentials into one reconnect notice", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        passed: false,
        outcome: "incomplete",
        checks: [
          {
            id: "server-initialize",
            category: "core",
            title: "Server Initialize",
            description: "Server responds to initialize.",
            status: "skipped",
            skipReason: "could-not-run",
            durationMs: 0,
            error: {
              message:
                "The server requires authorization (HTTP 401) and this run had no accepted credentials, so this check could not run.",
            },
            details: { authorizationRequired: true, statusCode: 401 },
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // A 401 is the server doing its job: INCOMPLETE and the next step, never
    // a red FAILED.
    const header = suiteHeader("protocol");
    expect(within(header).getByText("INCOMPLETE")).toBeDefined();
    expect(within(header).queryByText("FAILED")).toBeNull();
    expect(
      screen.getByText(/Some checks could not run without sign-in/),
    ).toBeDefined();
    // The headline names the sign-in rather than judging the server.
    expect(
      screen.getByText(
        "Incomplete. 1 check could not run because sign-in failed. Reconnect the server and run again.",
      ),
    ).toBeDefined();
    expect(
      screen.getByText(
        /Reconnect the server with OAuth.*or update its access\s+token/s,
      ),
    ).toBeDefined();
  });

  it("blames sign-in only for the scored checks it blocked", async () => {
    const refused = {
      category: "core",
      description: "Needs a session.",
      status: "skipped",
      skipReason: "could-not-run",
      durationMs: 0,
      details: { authorizationRequired: true, statusCode: 401 },
    } as const;
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        passed: false,
        outcome: "incomplete",
        checks: [
          { ...refused, id: "server-initialize", title: "Server Initialize" },
          // Refused too, but unscored, so it is not in `couldNotRun`.
          { ...refused, id: "wire-schema-valid", title: "Wire schema" },
          {
            id: "ping",
            category: "core",
            title: "Ping",
            description: "Ping.",
            status: "skipped",
            skipReason: "could-not-run",
            durationMs: 0,
          },
        ],
        profile: {
          profileId: "mcp-protocol",
          profileVersion: "1",
          manifestDigest: "digest",
          checkerVersion: "1",
          pendingCheckIds: ["wire-schema-valid"],
        },
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(
      screen.getByText(
        "Incomplete. 1 check could not run because sign-in failed. 1 more could not run. Reconnect the server and run again.",
      ),
    ).toBeDefined();
  });

  it("shows no reconnect notice when nothing waited on authorization", async () => {
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(screen.queryByText(/Some checks could not run without sign-in/)).toBeNull();
  });

  it("badges a finished-but-failing suite as failed, not passed", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({ passed: false }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // Finishing only says the run ended; a failing suite must not read green.
    const header = suiteHeader("protocol");
    expect(within(header).getByText("FAILED")).toBeDefined();
    expect(within(header).queryByText("PASSED")).toBeNull();
  });

  it("marks a pending failed protocol check unscored and leaves a scored failure unmarked", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        passed: true,
        checks: [
          {
            id: "ping",
            category: "core",
            title: "Ping",
            description: "Ping.",
            status: "failed",
            durationMs: 1,
            error: { message: "pong missing" },
          },
          {
            id: "wire-schema-valid",
            category: "protocol",
            title: "Wire schema is valid",
            description: "Schema check.",
            status: "failed",
            durationMs: 1,
            error: { message: "schema mismatch" },
          },
        ],
        profile: {
          profileId: "mcp-protocol",
          profileVersion: "1",
          manifestDigest: "digest",
          checkerVersion: "1",
          pendingCheckIds: ["wire-schema-valid"],
        },
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    const pendingRow = screen
      .getByText("Wire schema is valid")
      .closest("button");
    expect(pendingRow).toHaveTextContent("unscored");
    expect(
      screen
        .getByTitle(/Unscored checks don't count toward the score/)
        .closest("button"),
    ).toBe(pendingRow);
    // An unscored finding reads as information, not as a failure that counts.
    fireEvent.click(pendingRow!);
    expect(screen.getByText("schema mismatch")).toHaveClass(
      "text-muted-foreground",
    );

    const scoredRow = screen.getByText("Ping").closest("button");
    expect(scoredRow).not.toHaveTextContent("unscored");
    fireEvent.click(scoredRow!);
    expect(screen.getByText("pong missing")).toHaveClass("text-red-600");
  });

  it("marks an Apps check the run left out of the score as unscored", async () => {
    const failed = {
      category: "tools",
      description: "ui",
      status: "failed",
      durationMs: 1,
    } as const;
    setupSuccessfulRunMocks({
      apps: createAppsResult({
        checks: [
          {
            ...failed,
            id: "ui-tool-metadata-valid",
            title: "UI Tool Metadata Valid",
            error: { message: "bad metadata" },
          },
          {
            ...failed,
            id: "ui-tool-input-schema-valid",
            title: "UI Tool Input Schema Valid",
            error: { message: "bad schema" },
          },
        ],
        profile: { pendingCheckIds: ["ui-tool-input-schema-valid"] },
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    const pendingRow = screen
      .getByText("UI Tool Input Schema Valid")
      .closest("button");
    expect(pendingRow).toHaveTextContent("unscored");
    expect(
      screen.getByText("UI Tool Metadata Valid").closest("button"),
    ).not.toHaveTextContent("unscored");
  });

  it("badges a suite whose only finished check is unscored as unscored, not incomplete", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        passed: false,
        outcome: "incomplete",
        checks: [
          {
            id: "wire-schema-valid",
            category: "protocol",
            title: "Wire schema is valid",
            description: "Schema check.",
            status: "passed",
            durationMs: 1,
          },
        ],
        profile: {
          profileId: "mcp-protocol",
          profileVersion: "1",
          manifestDigest: "digest",
          checkerVersion: "1",
          pendingCheckIds: ["wire-schema-valid"],
        },
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    const header = suiteHeader("protocol");
    expect(within(header).getByText("UNSCORED")).toBeDefined();
    expect(within(header).queryByText("INCOMPLETE")).toBeNull();
  });

  it.each([
    [
      "a 401",
      { authorizationRequired: true, statusCode: 401 },
      "Incomplete. 1 check could not run because sign-in failed. Reconnect the server and run again.",
    ],
    [
      "a timeout",
      { timedOut: true, timeoutMs: 30000 },
      "Incomplete. 1 check could not run because the server did not answer in time. 1 more could not run.",
    ],
  ])(
    "reads a run of only unscored checks as incomplete when %s stopped one",
    async (_cause, details, verdict) => {
      const unscored = (id: string, more: object) => ({
        id,
        category: "protocol" as const,
        title: id,
        description: "Unscored check.",
        durationMs: 0,
        ...more,
      });
      const stopped = { status: "skipped", skipReason: "could-not-run" };
      setupSuccessfulRunMocks({
        protocol: createProtocolResult({
          passed: false,
          outcome: "incomplete",
          checks: [
            unscored("wire-schema-valid", { status: "passed" }),
            unscored("unscored-stopped", { ...stopped, details }),
            ...("timedOut" in details
              ? [unscored("unscored-unrun", stopped)]
              : []),
          ] as MCPConformanceResult["checks"],
          profile: {
            profileId: "mcp-protocol",
            profileVersion: "1",
            manifestDigest: "digest",
            checkerVersion: "1",
            pendingCheckIds: [
              "wire-schema-valid",
              "unscored-stopped",
              "unscored-unrun",
            ],
          },
        }),
      });

      render(<ConformanceTab server={createHttpServer()} />);
      await runToCompletion();

      expect(screen.getByText(verdict)).toBeDefined();
      expect(screen.queryByText(/^Finished\./)).toBeNull();
      const header = suiteHeader("protocol");
      expect(within(header).getByText("INCOMPLETE")).toBeDefined();
      expect(within(header).queryByText("UNSCORED")).toBeNull();
    },
  );

  it("reads a run of only unscored checks as finished when each passed or failed", async () => {
    const unscored = (id: string, status: "passed" | "failed") => ({
      id,
      category: "protocol" as const,
      title: id,
      description: "Unscored check.",
      status,
      durationMs: 1,
    });
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        passed: false,
        outcome: "incomplete",
        checks: [
          unscored("wire-schema-valid", "passed"),
          unscored("unscored-failed", "failed"),
        ] as MCPConformanceResult["checks"],
        profile: {
          profileId: "mcp-protocol",
          profileVersion: "1",
          manifestDigest: "digest",
          checkerVersion: "1",
          pendingCheckIds: ["wire-schema-valid", "unscored-failed"],
        },
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(
      screen.getByText(
        "Finished. No check in this run is scored.",
      ),
    ).toBeDefined();
    expect(within(suiteHeader("protocol")).getByText("UNSCORED")).toBeDefined();
  });

  it("badges an incomplete tasks run distinctly from a passing one", async () => {
    setupSuccessfulRunMocks();
    mockRunTasks.mockResolvedValue({
      success: true,
      result: createTasksResult({ passed: false, outcome: "incomplete" }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(within(suiteHeader("tasks")).getByText("INCOMPLETE")).toBeDefined();
  });

  it("shows Tasks advice the run could not judge as a grey line", async () => {
    setupSuccessfulRunMocks();
    const reason =
      "Not checked: the task didn't fail, so there was no failure reason to look at.";
    mockRunTasks.mockResolvedValue({
      success: true,
      result: createTasksResult({
        uncheckedAdvice: [
          {
            id: "tasks-readiness-failed-status-message",
            title: "Failed Task Status Message",
            reason,
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(screen.getByText("Failed Task Status Message")).toBeDefined();
    expect(screen.getByText(reason)).toHaveClass("text-muted-foreground");
  });

  it("shows which URLs were probed on a failed OAuth step", async () => {
    setupSuccessfulRunMocks({
      oauth: createOAuthResult({
        passed: false,
        outcome: "failed",
        summary:
          "OAuth conformance failed at Request Resource Metadata: Resource server does not implement OAuth 2.0 Protected Resource Metadata.",
        steps: [
          {
            step: "request_resource_metadata",
            title: "Request Resource Metadata",
            summary: "The client requests RFC9728 resource metadata.",
            status: "failed",
            durationMs: 34,
            logs: [],
            httpAttempts: [
              {
                step: "request_resource_metadata",
                timestamp: 1712700000000,
                request: {
                  method: "GET",
                  url: "https://example.com/.well-known/oauth-protected-resource/mcp",
                  headers: {},
                },
                response: { status: 404, statusText: "Not Found", headers: {} },
                duration: 12,
              },
              {
                step: "request_resource_metadata",
                timestamp: 1712700000001,
                request: {
                  method: "GET",
                  url: "https://example.com/.well-known/oauth-protected-resource",
                  headers: {},
                },
                response: { status: 404, statusText: "Not Found", headers: {} },
                duration: 22,
              },
            ],
            error: {
              message:
                "Resource server does not implement OAuth 2.0 Protected Resource Metadata.",
            },
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    clickRow("Request Resource Metadata");

    // Both fallback probes are named, so the reader knows what to implement.
    expect(isCollapsed(screen.getByText("Requests tried"))).toBe(false);
    expect(
      screen.getByText(
        "https://example.com/.well-known/oauth-protected-resource/mcp",
      ),
    ).toBeDefined();
    expect(
      screen.getByText(
        "https://example.com/.well-known/oauth-protected-resource",
      ),
    ).toBeDefined();
    expect(screen.getAllByText("404").length).toBe(2);
  });

  it("shows why an OAuth step could not run", async () => {
    setupSuccessfulRunMocks({
      oauth: createOAuthResult({
        passed: false,
        outcome: "incomplete",
        steps: [
          {
            step: "request_resource_metadata",
            title: "Request Resource Metadata",
            summary: "The client requests RFC9728 resource metadata.",
            status: "skipped",
            skipReason: "could-not-run",
            durationMs: 0,
            logs: [],
            httpAttempts: [],
            error: { message: "The authorization server timed out." },
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // The row shows its status; the reason waits for the row to open.
    const row = screen.getByText("Request Resource Metadata").closest("button");
    expect(row).not.toBeNull();
    expect(within(row!).getByText("!")).toBeInTheDocument();
    const reason = "The authorization server timed out.";
    expect(within(row!).queryByText(reason)).toBeNull();
    fireEvent.click(row!);
    expect(screen.getByText(reason).closest("[inert]")).toBeNull();
  });
});

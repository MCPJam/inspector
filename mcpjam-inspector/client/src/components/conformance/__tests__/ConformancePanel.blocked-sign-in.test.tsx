import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  mockRunTasks,
  mockStartOAuth,
  setupSuccessfulRunMocks,
  clickRun,
  createHttpServer,
  resetPanelTest,
} from "./conformance-panel-harness";
import {
  render,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { ConformanceTab } from "../ConformanceTab";

beforeEach(resetPanelTest);

describe("ConformanceTab blocked sign-in window", () => {
  const AUTH_URL = "https://auth.example.com/authorize?client_id=c";
  const DIALOG_TITLE = "Your browser blocked the sign-in window";

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setupAuthorizationNeeded() {
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: AUTH_URL,
    });
  }

  it("asks in a dialog when the browser blocks the sign-in window", async () => {
    setupAuthorizationNeeded();
    vi.spyOn(window, "open").mockReturnValue(null);
    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(DIALOG_TITLE)).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "OAuth checks need you to sign in to http-server. The other checks keep running.",
      ),
    ).toBeInTheDocument();
    // It opens on its own, so a stray key must not land on Skip OAuth.
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "Open sign-in page" }),
      ).toHaveFocus(),
    );
  });

  it("keeps the dialog open when the browser blocks the window again", async () => {
    setupAuthorizationNeeded();
    vi.spyOn(window, "open").mockReturnValue(null);
    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();
    const dialog = await screen.findByRole("alertdialog");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Open sign-in page" }),
    );

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("skips OAuth from the dialog", async () => {
    setupAuthorizationNeeded();
    vi.spyOn(window, "open").mockReturnValue(null);
    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();
    const dialog = await screen.findByRole("alertdialog");

    fireEvent.click(within(dialog).getByRole("button", { name: "Skip OAuth" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(
      screen.getByText("OAuth was skipped, so it is not scored for this run."),
    ).toBeInTheDocument();
  });

  it("shows no dialog when the sign-in window opens", async () => {
    setupAuthorizationNeeded();
    vi.spyOn(window, "open").mockReturnValue({} as Window);
    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();

    expect(
      await screen.findByText("Waiting for browser authorization..."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it.each([
    {
      scenario: "a newer shared S005 tool",
      sharedCapabilityProbe: { toolName: "hello-typed" },
      expectedCapabilityProbe: { toolName: "hello-typed" },
    },
    {
      scenario: "a cleared shared S005 tool",
      sharedCapabilityProbe: undefined,
      expectedCapabilityProbe: undefined,
    },
  ])(
    "moves Tasks overrides from browser storage to the server and respects $scenario when Settings saves",
    async ({ sharedCapabilityProbe, expectedCapabilityProbe }) => {
      setupSuccessfulRunMocks();
      const alpha = createHttpServer({ name: "alpha" });
      const local = {
        tasksProbe: { toolName: "default-job" },
        loggingCapabilityProbe: { toolName: "stale-hello-tool" },
        tasksOverrides: {
          "tasks-inline-result": {
            toolName: "custom-job",
            arguments: { fast: true },
          },
        },
      };
      window.localStorage.setItem(
        "mcpjam.conformance.probes.v1:alpha",
        JSON.stringify(local),
      );
      const selection = {
        protocol: [],
        apps: [],
        tasks: ["tasks-inline-result"],
        oauth: false,
      } satisfies import("@/hooks/use-conformance-run").ConformanceSelection;
      const save = vi.fn(
        async (_name: string, _selection: unknown, _inputs?: unknown) => {},
      );
      const sharedInputs = {
        tasksProbe: { toolName: "shared-job" },
        ...(sharedCapabilityProbe
          ? { loggingCapabilityProbe: sharedCapabilityProbe }
          : {}),
      };
      window.history.replaceState(null, "", "/conformance?run=alpha");
      render(
        <ConformanceTab
          server={alpha}
          servers={[alpha]}
          serverInputs={{ alpha: sharedInputs }}
          serverDefaults={{ alpha: selection }}
          onLoadServerDefaults={vi.fn(async () => ({
            selection,
            inputs: sharedInputs,
          }))}
          onSaveServerDefaults={save}
        />,
      );
      await waitFor(() =>
        expect(mockRunTasks).toHaveBeenCalledWith(
          "alpha",
          expect.objectContaining({
            toolName: "default-job",
            checkOverrides: {
              "tasks-inline-result": {
                toolName: "custom-job",
                toolArguments: { fast: true },
              },
            },
          }),
        ),
      );
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
      );
      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
      fireEvent.click(await screen.findByRole("checkbox", { name: "Run OAuth" }));
      await waitFor(() => expect(save).toHaveBeenCalled());
      const savedInputs = save.mock.calls.at(-1)?.[2];
      // None are saved with the server yet, so the save carries them there.
      expect(savedInputs).toHaveProperty(
        "tasksOverrides",
        local.tasksOverrides,
      );
      if (expectedCapabilityProbe) {
        expect(savedInputs).toHaveProperty(
          "loggingCapabilityProbe",
          expectedCapabilityProbe,
        );
      } else {
        expect(savedInputs).not.toHaveProperty("loggingCapabilityProbe");
      }
      // Once the save lands, browser storage no longer holds them.
      await waitFor(() =>
        expect(
          JSON.parse(
            window.localStorage.getItem("mcpjam.conformance.probes.v1:alpha")!,
          ),
        ).toEqual({
          tasksProbe: local.tasksProbe,
          ...(expectedCapabilityProbe
            ? { loggingCapabilityProbe: expectedCapabilityProbe }
            : {}),
        }),
      );
    },
  );

  it("runs with the Tasks picks saved with the server after a reload, over ones left in browser storage", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    // What an older build left behind on this browser.
    window.localStorage.setItem(
      "mcpjam.conformance.probes.v1:alpha",
      JSON.stringify({
        tasksOverrides: { "tasks-inline-result": { toolName: "stale-job" } },
      }),
    );
    const selection = {
      protocol: [],
      apps: [],
      tasks: ["tasks-inline-result", "tasks-update-ack-shape"],
      oauth: false,
    } satisfies import("@/hooks/use-conformance-run").ConformanceSelection;
    const sharedInputs = {
      tasksProbe: { toolName: "shared-job" },
      tasksOverrides: {
        "tasks-inline-result": { toolName: "saved-job" },
        "tasks-update-ack-shape": {
          toolName: "ask-job",
          inputResponses: { name: { action: "accept" } },
        },
      },
    };
    const save = vi.fn(
      async (_name: string, _selection: unknown, _inputs?: unknown) => {},
    );
    window.history.replaceState(null, "", "/conformance?run=alpha");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        serverInputs={{ alpha: sharedInputs }}
        serverDefaults={{ alpha: selection }}
        onLoadServerDefaults={vi.fn(async () => ({
          selection,
          inputs: sharedInputs,
        }))}
        onSaveServerDefaults={save}
      />,
    );
    await waitFor(() =>
      expect(mockRunTasks).toHaveBeenCalledWith(
        "alpha",
        expect.objectContaining({
          toolName: "shared-job",
          checkOverrides: {
            "tasks-inline-result": { toolName: "saved-job" },
            "tasks-update-ack-shape": {
              toolName: "ask-job",
              inputResponses: { name: { action: "accept" } },
            },
          },
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Run OAuth" }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls.at(-1)?.[2]).toHaveProperty(
      "tasksOverrides",
      sharedInputs.tasksOverrides,
    );
    // The stale picks go once the save lands.
    await waitFor(() =>
      expect(
        window.localStorage.getItem("mcpjam.conformance.probes.v1:alpha") ?? "",
      ).not.toContain("tasksOverrides"),
    );
  });

});

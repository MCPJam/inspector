import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { AppRouteReactContext } from "@/lib/app-route-context";
import { EvalServerConnectionError } from "@/lib/eval-launch-reason";
import {
  CHOOSE_ORG_JUDGE_MODEL,
  connectOutcome,
  hasBlockingPreflight,
  preflightJudgeOf,
  preflightTargets,
  readEnvironmentResolutions,
  runPreflight,
  scopePreflightToHosts,
  scopePreflightToEnvironments,
} from "../suite-run-preflight";
import { RunPreflightNotices } from "../run-preflight-notices";
import { SuiteRunReviewContent } from "../suite-run-review";
import { plannedPreflight } from "../suite-run-matrix";
import type { EvalCase, EvalSuite } from "../../evals/types";
import type { ComponentProps } from "react";
import type { ServerDetailModal } from "../../connection/ServerDetailModal";

vi.mock("../../connection/ServerDetailModal", async () => {
  const { Dialog, DialogContent, DialogTitle } = await import("@mcpjam/design-system/dialog");
  return {
    ServerDetailModal: (props: ComponentProps<typeof ServerDetailModal>) => (
      <Dialog open={props.isOpen} onOpenChange={(open) => !open && props.onClose()}>
        <DialogContent
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            if (!props.plugin && props.trigger) {
              event.preventDefault();
              props.trigger.focus();
            }
          }}
        >
          <DialogTitle>{props.plugin ? props.plugin.serverName : `${props.server.name} ${props.defaultTab}`}</DialogTitle>
        </DialogContent>
      </Dialog>
    ),
  };
});

const connected = { connectionStatus: "connected" };
const anthropicOff = {
  providers: [
    { providerKey: "anthropic", enabled: false },
    { providerKey: "openai", enabled: true },
  ],
};

describe("runPreflight", () => {
  it("tells a server the browser knows but has not connected from one the project no longer has", () => {
    expect(
      runPreflight({
        serverRefs: ["billing", "crm", "local", "gone"],
        servers: {
          billing: connected,
          crm: { connectionStatus: "failed" },
          // Configured in this inspector, outside the project's list.
          local: { connectionStatus: "disconnected" },
        },
        projectServers: [
          { _id: "srv-1", name: "billing" },
          { _id: "srv-2", name: "crm" },
        ],
        models: [],
      }),
    ).toMatchObject({ disconnected: ["crm", "local"], removed: ["gone"] });
  });

  // An environment's resolution also lists its pinned plugins' servers, which
  // neither the browser nor the project's server list knows.
  it("leaves a server nobody here knows to the run when told to", () => {
    expect(
      runPreflight({
        serverRefs: ["billing", "plugin-tools"],
        servers: { billing: { connectionStatus: "disconnected" } },
        projectServers: [{ _id: "srv-1", name: "billing" }],
        models: [],
        knownOnly: true,
      }),
    ).toMatchObject({ disconnected: ["billing"], removed: [] });
  });

  it("calls nothing removed while the project's servers are unknown", () => {
    expect(
      runPreflight({ serverRefs: ["gone"], servers: {}, models: [] }),
    ).toMatchObject({ disconnected: ["gone"], removed: [] });
  });

  it("matches a project server by id as well as by name", () => {
    expect(
      runPreflight({
        serverRefs: ["srv-1", "crm"],
        servers: {},
        projectServers: [
          { _id: "srv-1", name: "billing" },
          { _id: "srv-2", name: "crm" },
        ],
        models: [],
      }),
    ).toMatchObject({ disconnected: ["srv-1", "crm"], removed: [] });
  });

  it("names each provider the org has not enabled once", () => {
    expect(
      runPreflight({
        serverRefs: [],
        servers: {},
        models: [
          { model: "claude-sonnet-4-5", provider: "anthropic" },
          { model: "claude-opus-4-1", provider: "anthropic" },
          { model: "gpt-5", provider: "openai" },
          { model: "mistral-large", provider: "mistral" },
        ],
        orgConfig: anthropicOff,
      }).disabledProviders,
    ).toEqual(["anthropic", "mistral"]);
  });

  it("does not judge providers before the org config loads", () => {
    expect(
      runPreflight({
        serverRefs: [],
        servers: {},
        models: [{ model: "claude-sonnet-4-5", provider: "anthropic" }],
      }).disabledProviders,
    ).toEqual([]);
  });

  it("leaves out models the run does not need a provider for", () => {
    expect(
      runPreflight({
        serverRefs: [],
        servers: {},
        models: [
          // Already offered in the picker, so something serves it.
          { model: "claude-haiku-4-5", provider: "anthropic" },
          // MCPJam serves it; no org provider involved.
          { model: "anthropic/claude-haiku-4.5", provider: "anthropic" },
          { model: "widget-probe", provider: "none" },
          { model: "cursor/auto", provider: "cursor" },
        ],
        availableModelIds: ["claude-haiku-4-5"],
        orgConfig: anthropicOff,
      }).disabledProviders,
    ).toEqual([]);
  });
});

describe("preflightTargets", () => {
  const cases = [
    { _id: "one", models: [{ model: "gpt-5", provider: "openai" }] },
  ] as unknown as EvalCase[];
  const targets = (suite: Partial<EvalSuite>, runCases = cases) =>
    preflightTargets({
      suite: { _id: "suite", name: "S", ...suite } as EvalSuite,
      cases: runCases,
      environments: [
        {
          environmentId: "env-pinned",
          hostId: "claude",
          modelId: "openai/gpt-5",
        },
        { environmentId: "env-inherits", hostId: "claude" },
      ],
      hosts: [{ hostId: "claude", modelId: "anthropic/claude-sonnet-4-5" }],
      environmentServerRefs: ["billing"],
    });

  it("checks a legacy suite's own servers and its cases' models", () => {
    expect(targets({ environment: { servers: ["crm"] } } as never)).toEqual({
      serverRefs: ["crm"],
      models: [{ model: "gpt-5", provider: "openai" }],
    });
  });

  it("checks the configured servers but not target models for render checks", () => {
    const renderCases: EvalCase[] = [
      {
        ...cases[0],
        steps: [
          {
            kind: "toolCall",
            id: "call",
            serverName: "crm",
            toolName: "read",
            arguments: {},
          },
        ],
      },
    ];
    expect(
      targets({ environment: { servers: ["crm"] } } as never, renderCases),
    ).toEqual({ serverRefs: ["crm"], models: [] });
    expect(
      targets({ environmentIds: ["env-pinned", "env-inherits"] }, renderCases),
    ).toEqual({ serverRefs: ["billing"], models: [] });
  });

  it("checks an environment's model, else its client's, and its resolved servers", () => {
    expect(
      targets({
        environment: { servers: ["legacy"] },
        environmentIds: ["env-pinned", "env-inherits"],
      } as never),
    ).toEqual({
      serverRefs: ["billing"],
      models: [
        { model: "openai/gpt-5", provider: "openai" },
        { model: "anthropic/claude-sonnet-4-5", provider: "anthropic" },
      ],
    });
  });

  it("checks the cells the run will launch when they are known", () => {
    expect(
      preflightTargets({
        suite: { _id: "s", name: "S", environmentIds: ["env-pinned"] } as never,
        cases,
        environments: [],
        hosts: [{ hostId: "claude", modelId: "anthropic/claude-sonnet-4-5" }],
        environmentServerRefs: ["billing"],
        targets: [
          { hostId: "claude", modelId: "openai/gpt-5" },
          { hostId: "claude" },
        ],
      }).models,
    ).toEqual([
      { model: "openai/gpt-5", provider: "openai" },
      { model: "anthropic/claude-sonnet-4-5", provider: "anthropic" },
    ]);
  });

  it("checks nothing for an SDK suite, which runs in the environment picked for it", () => {
    expect(
      targets({
        source: "sdk",
        environment: { servers: ["ci-only"] },
      } as never),
    ).toEqual({ serverRefs: [], models: [] });
  });
});

describe("readEnvironmentResolutions", () => {
  const deletedServer = new ConvexError({
    code: "ENV_SERVERS_UNRESOLVED",
    message:
      'Environment "Claude" has a deleted server "crm" in its server group. Choose the environment\'s servers again before running.',
  });

  it("collects each environment's servers by name, else by id", () => {
    expect(
      readEnvironmentResolutions({
        "env-a": { servers: [{ serverId: "srv-1", name: "billing" }] },
        "env-b": { servers: [{ serverId: "srv-2" }] },
        "env-c": undefined,
      }),
    ).toEqual({
      serverRefs: ["billing", "srv-2"],
      refusals: [],
      refusalByEnvironment: {},
    });
  });

  it("remembers which environment each refusal came from", () => {
    expect(
      readEnvironmentResolutions({
        "env-a": deletedServer,
        "env-b": { servers: [] },
      }).refusalByEnvironment,
    ).toEqual({ "env-a": deletedServer.data.message });
  });

  it("reports a launch refusal once, in the backend's words", () => {
    expect(
      readEnvironmentResolutions({
        "env-a": deletedServer,
        "env-b": deletedServer,
      }).refusals,
    ).toEqual([
      'Environment "Claude" has a deleted server "crm" in its server group. Choose the environment\'s servers again before running.',
    ]);
  });

  // The run route picks a local or hosted venue server-side; the browser
  // resolves as hosted, so a venue-only refusal may not apply to the launch.
  it("leaves a refusal that depends on where the run executes to the run route", () => {
    expect(
      readEnvironmentResolutions({
        "env-a": new ConvexError({
          code: "ENV_LOCAL_SERVERS_REQUIRED",
          message: "This environment requires a local runner.",
        }),
        "env-b": new ConvexError({
          code: "ENV_PLUGIN_COMPONENT_UNSUPPORTED",
          message: "Can't be used in a hosted run.",
        }),
      }).refusals,
    ).toEqual([]);
  });

  // A new cell brings its own client and model; it copies only the setup.
  it("ignores a template's client and model refusals, not its setup's", () => {
    const refusal = (code: string) =>
      new ConvexError({ code, message: `${code} message` });
    expect(
      readEnvironmentResolutions(
        {
          template: refusal("ENV_MODEL_REQUIRED"),
          "template-host": refusal("ENV_HOST_MISSING"),
          "template-servers": refusal("ENV_SERVERS_UNRESOLVED"),
          launched: refusal("ENV_MODEL_REQUIRED"),
        },
        new Set(["template", "template-host", "template-servers"]),
      ).refusals,
    ).toEqual(["ENV_SERVERS_UNRESOLVED message", "ENV_MODEL_REQUIRED message"]);
  });

  it("leaves a failure that is not a launch refusal to the run route", () => {
    expect(
      readEnvironmentResolutions({
        "env-a": new Error("Not a member of this project"),
        "env-b": new ConvexError({
          code: "RATE_LIMITED",
          message: "Slow down",
        }),
      }),
    ).toEqual({ serverRefs: [], refusals: [], refusalByEnvironment: {} });
  });
});

describe("scopePreflightToHosts", () => {
  const suite = {
    _id: "s",
    name: "S",
    environment: { servers: [] },
    hostAttachments: [
      { namedHostId: "a", resolvedServerNames: ["ok"] },
      { namedHostId: "b", resolvedServerNames: ["gone", "flaky"] },
    ],
  } as unknown as EvalSuite;
  const preflight = {
    disconnected: ["flaky"],
    removed: ["gone"],
    refused: [],
    disabledProviders: [],
    serverName: (ref: string) => ref,
  };

  it("drops server problems that only a deselected client has", () => {
    expect(scopePreflightToHosts(preflight, suite, ["a"])).toMatchObject({
      disconnected: [],
      removed: [],
    });
    expect(scopePreflightToHosts(preflight, suite, ["a", "b"])).toMatchObject({
      disconnected: ["flaky"],
      removed: ["gone"],
    });
  });
});

describe("connectOutcome", () => {
  const result = (over: Record<string, string[]>) => ({
    readyServerNames: [],
    missingServerNames: [],
    failedServerNames: [],
    reauthServerNames: [],
    ...over,
  });

  it("says nothing once the server is ready", () => {
    expect(connectOutcome("crm", result({ readyServerNames: ["crm"] }))).toBe(
      null,
    );
  });

  it("names a server that needs authorizing", () => {
    expect(connectOutcome("crm", result({ reauthServerNames: ["crm"] }))).toBe(
      "crm needs authorizing before it can connect.",
    );
  });

  it("names a server that didn't connect", () => {
    expect(connectOutcome("crm", result({ failedServerNames: ["crm"] }))).toBe(
      "Couldn't connect to crm. Check that the server is running.",
    );
  });
});

const connectionSuite = {
  _id: "suite",
  name: "Checkout",
  environment: { servers: ["crm"] },
} as unknown as EvalSuite;
const connectionCases = [{ _id: "one", runs: 1, models: [] }] as unknown as EvalCase[];

describe("Run review server actions", () => {
  it("opens server configuration over the run sheet and reconnects from the menu", async () => {
    const connect = vi.fn().mockResolvedValue(null);
    const onClose = vi.fn();
    render(
      <AppRouteReactContext.Provider value={{ displayServerConfigs: { crm: { name: "crm" } } }}>
        <SuiteRunReviewContent
          suite={connectionSuite}
          cases={connectionCases}
          hostNamesById={new Map()}
          onStart={vi.fn()}
          onClose={onClose}
          preflight={{
            disconnected: [],
            serverNames: ["crm"],
            serverConnection: () => ({
              connected: true,
              serverId: "crm-id",
            }),
            removed: [],
            refused: [],
            disabledProviders: [],
            serverName: (ref) => ref,
            connect,
          }}
        />
      </AppRouteReactContext.Provider>,
    );
    expect(screen.queryByRole("switch")).toBeNull();
    const actions = screen.getByRole("button", { name: "Actions for crm" });
    actions.focus();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByRole("menu", { name: "Actions for crm" })).toBeInTheDocument();
    await userEvent.keyboard("{End}{Enter}");
    const configuration = await screen.findByRole("dialog", {
      name: "crm configuration",
    });
    const closeConfiguration = within(configuration).getByRole("button", {
      name: "Close",
    });
    await waitFor(() => expect(closeConfiguration).toHaveFocus());
    await userEvent.click(closeConfiguration);
    await waitFor(() => expect(actions).toHaveFocus());
    await userEvent.keyboard("{Enter}{End}{Enter}");
    await screen.findByRole("dialog", { name: "crm configuration" });
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "crm configuration" })).toBeNull();
    await waitFor(() => expect(actions).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: /Set up run/ })).toBeInTheDocument();
    await userEvent.click(actions);
    await userEvent.click(screen.getByRole("menuitem", { name: "Reconnect" }));
    expect(connect).toHaveBeenCalledWith("crm", { reconnect: true });
  });

  it.each([
    ["Reauthenticate crm to continue.", "Reauthenticate crm to continue."],
    [
      "OAuth consent is required for crm. Click Reconnect to continue.",
      "Reauthenticate crm to continue.",
    ],
    [
      "Unexpected upstream response",
      "Couldn't connect to crm. Check that the server is running.",
    ],
  ])("shows a safe inline message when Reconnect rejects with %s", async (reason, message) => {
    const connect = vi.fn().mockRejectedValue(new Error(reason));
    render(
      <SuiteRunReviewContent
        suite={connectionSuite}
        cases={connectionCases}
        hostNamesById={new Map()}
        onStart={vi.fn()}
        onClose={vi.fn()}
        preflight={{
          disconnected: [],
          serverNames: ["crm"],
          serverConnection: () => ({ connected: true }),
          removed: [],
          refused: [],
          disabledProviders: [],
          serverName: (ref) => ref,
          connect,
        }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Actions for crm" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Reconnect" }));
    expect(connect).toHaveBeenCalledWith("crm", { reconnect: true });
    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByRole("button", { name: "Connect" })).toBeEnabled();
  });

  it("connects a disconnected server from the sheet", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    render(
      <SuiteRunReviewContent
        suite={connectionSuite}
        cases={connectionCases}
        hostNamesById={new Map()}
        onStart={vi.fn()}
        onClose={vi.fn()}
        preflight={{
          disconnected: ["crm"],
          serverNames: ["crm"],
          serverConnection: () => ({ connected: false }),
          removed: [],
          refused: [],
          disabledProviders: [],
          serverName: (ref) => ref,
          connect,
        }}
      />,
    );
    expect(screen.queryByTestId("preflight-notice")).toBeNull();
    expect(screen.queryByText("Connect")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Actions for crm" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Connect" }));
    expect(connect).toHaveBeenCalledWith("crm");
  });

  it("offers Connect in the notice and clears the failure on a successful retry", async () => {
    const connect = vi.fn().mockResolvedValueOnce("crm didn't connect.").mockResolvedValueOnce(null);
    render(
      <SuiteRunReviewContent
        suite={connectionSuite}
        cases={connectionCases}
        hostNamesById={new Map()}
        onStart={vi.fn()}
        onClose={vi.fn()}
        preflight={{
          disconnected: ["crm"],
          serverNames: ["crm"],
          serverConnection: () => ({ connected: false }),
          removed: [],
          refused: [],
          disabledProviders: [],
          serverName: (ref) => ref,
          connect,
        }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Actions for crm" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Connect" }));
    expect(screen.getByRole("alert")).toHaveTextContent("crm didn't connect.");
    await userEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(connect).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("drops a connect failure once the server connects some other way", async () => {
    const preflight = {
      disconnected: ["crm"],
      serverNames: ["crm"],
      serverConnection: () => ({ connected: false }),
      removed: [],
      refused: [],
      disabledProviders: ["anthropic"],
      serverName: (ref: string) => ref,
      connect: vi.fn().mockResolvedValue("crm didn't connect."),
    };
    const review = (state: typeof preflight) => (
      <SuiteRunReviewContent
        suite={connectionSuite}
        cases={connectionCases}
        hostNamesById={new Map()}
        onStart={vi.fn()}
        onClose={vi.fn()}
        preflight={state}
      />
    );
    const { rerender } = render(review(preflight));
    await userEvent.click(screen.getByRole("button", { name: "Actions for crm" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Connect" }));
    expect(screen.getByRole("alert")).toHaveTextContent("crm didn't connect.");
    // Connected from the Servers page; the provider notice keeps the box up.
    rerender(
      review({ ...preflight, disconnected: [], serverConnection: () => ({ connected: true }) }),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("RunPreflightNotices", () => {
  it("asks a member for the org's Cursor key once, without the model hint", () => {
    const key =
      "Ask an org admin to add a Cursor key in Organization → AI providers.";
    const notices = (orgConfigProblems: string[]) => (
      <RunPreflightNotices
        preflight={{
          disconnected: [],
          removed: [],
          refused: [],
          disabledProviders: [],
          orgConfigProblems,
          serverName: (ref) => ref,
        }}
      />
    );
    const { rerender } = render(notices([key]));
    expect(screen.getByText(key)).toBeInTheDocument();
    expect(screen.queryByText(/if no organization model fits/)).toBeNull();
    rerender(
      notices([key, "Choose a judge model from an organization provider."]),
    );
    expect(
      screen.getByText("Choose an organization judge model in suite settings."),
    ).toBeInTheDocument();
  });

  it("gives each message its own notice", () => {
    render(
      <RunPreflightNotices
        preflight={{
          disconnected: [],
          removed: ["linear"],
          refused: [],
          disabledProviders: ["ollama"],
          serverName: (ref) => ref,
          manageModels: vi.fn(),
        }}
      />,
    );
    const notices = screen.getAllByTestId("preflight-notice");
    expect(notices).toHaveLength(2);
    expect(notices[0]).toHaveTextContent(/linear is no longer in this project/);
    expect(notices[0]).toHaveTextContent("Open Servers");
    expect(notices[1]).toHaveTextContent(/Ollama isn't enabled/);
    expect(notices[1]).toHaveTextContent("Manage models");
  });

  it("sends an unset judge to suite settings, not AI providers", async () => {
    const onEditSettings = vi.fn();
    const manageModels = vi.fn();
    render(
      <RunPreflightNotices
        onEditSettings={onEditSettings}
        preflight={{
          disconnected: [],
          removed: [],
          refused: [],
          disabledProviders: [],
          orgConfigProblems: [CHOOSE_ORG_JUDGE_MODEL],
          serverName: (ref) => ref,
          manageModels,
        }}
      />,
    );
    const notice = screen.getByTestId("preflight-notice");
    expect(notice).not.toHaveTextContent("Manage AI providers");
    await userEvent.click(
      within(notice).getByRole("button", { name: "Open suite settings" }),
    );
    expect(onEditSettings).toHaveBeenCalledOnce();
    expect(manageModels).not.toHaveBeenCalled();
  });

  it("links a disabled provider to the org's model settings", async () => {
    const manageModels = vi.fn();
    render(
      <RunPreflightNotices
        preflight={{
          disconnected: [],
          removed: [],
          refused: [],
          disabledProviders: ["anthropic"],
          serverName: (ref) => ref,
          manageModels,
        }}
      />,
    );
    expect(
      screen.getByText(/Anthropic isn't enabled in your organization/),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Manage models" }),
    );
    expect(manageModels).toHaveBeenCalled();
  });
});

describe("Set up run with a preflight", () => {
  const suite = {
    _id: "suite",
    name: "Checkout",
    environment: { servers: ["gone"] },
  } as unknown as EvalSuite;
  const cases = [{ _id: "one", runs: 1, models: [] }] as unknown as EvalCase[];

  it("sends a launch refusal to the suite's settings, not to Servers", async () => {
    const editSettings = vi.fn();
    render(
      <RunPreflightNotices
        preflight={{
          disconnected: [],
          removed: [],
          refused: ['Environment "Claude" has a deleted server "crm".'],
          disabledProviders: [],
          serverName: (ref) => ref,
        }}
        onEditSettings={editSettings}
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Open Servers" }),
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Open suite settings" }),
    );
    expect(editSettings).toHaveBeenCalled();
  });

  it("starts once the client whose server is gone is deselected", async () => {
    const legacy = {
      _id: "suite",
      name: "Checkout",
      environment: { servers: [] },
      hostAttachments: [
        { namedHostId: "a", hostName: "A", resolvedServerNames: ["ok"] },
        { namedHostId: "b", hostName: "B", resolvedServerNames: ["gone"] },
      ],
    } as unknown as EvalSuite;
    render(
      <SuiteRunReviewContent
        suite={legacy}
        cases={cases}
        hostNamesById={new Map()}
        onStart={vi.fn()}
        onClose={vi.fn()}
        preflight={{
          disconnected: [],
          removed: ["gone"],
          refused: [],
          disabledProviders: [],
          serverName: (ref) => ref,
        }}
      />,
    );
    expect(screen.getByRole("button", { name: /Start run/ })).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: /^B/ }));
    expect(screen.getByRole("button", { name: /Start run/ })).toBeEnabled();
    expect(screen.queryByText(/gone is no longer/)).not.toBeInTheDocument();
  });

  // An older deployment picks environments with checkboxes, not the matrix.
  it("starts once the environment the backend refuses is deselected", async () => {
    render(
      <SuiteRunReviewContent
        suite={
          {
            _id: "suite",
            name: "Checkout",
            environment: { servers: [] },
            environmentIds: ["env-a", "env-b"],
          } as unknown as EvalSuite
        }
        cases={cases}
        environments={[
          { environmentId: "env-a", hostId: "h1", modelId: "model-a" },
          { environmentId: "env-b", hostId: "h1", modelId: "model-b" },
        ]}
        hostNamesById={new Map([["h1", "Claude"]])}
        onStart={vi.fn()}
        onClose={vi.fn()}
        preflight={{
          disconnected: [],
          removed: [],
          refused: ["env-a refused"],
          refusalByEnvironment: { "env-a": "env-a refused" },
          disabledProviders: [],
          serverName: (ref) => ref,
        }}
      />,
    );
    expect(screen.getByRole("button", { name: /Start run/ })).toBeDisabled();
    await userEvent.click(screen.getByRole("checkbox", { name: /model-a/ }));
    expect(screen.getByRole("button", { name: /Start run/ })).toBeEnabled();
    expect(screen.queryByText("env-a refused")).not.toBeInTheDocument();
  });

  it("blocks Start on an environment the backend refuses to launch", () => {
    render(
      <SuiteRunReviewContent
        suite={suite}
        cases={cases}
        hostNamesById={new Map()}
        onStart={vi.fn()}
        onClose={vi.fn()}
        preflight={{
          disconnected: [],
          removed: [],
          refused: ['Environment "Claude" has a deleted server "crm".'],
          disabledProviders: [],
          serverName: (ref) => ref,
        }}
      />,
    );
    expect(screen.getByRole("button", { name: /Start run/ })).toBeDisabled();
    expect(
      screen.getByText(/Environment "Claude" has a deleted server "crm"/),
    ).toBeInTheDocument();
  });

  it("holds Start while a server is connecting from the sheet", async () => {
    let finish!: (value: string | null) => void;
    render(
      <SuiteRunReviewContent
        suite={suite}
        cases={cases}
        hostNamesById={new Map()}
        onStart={vi.fn()}
        onClose={vi.fn()}
        preflight={{
          disconnected: ["crm"],
          serverNames: ["crm"],
          serverConnection: () => ({ connected: false }),
          removed: [],
          refused: [],
          disabledProviders: [],
          serverName: (ref) => ref,
          connect: () => new Promise((resolve) => (finish = resolve)),
        }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Actions for crm" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Connect" }));
    expect(screen.getByRole("button", { name: /Start run/ })).toBeDisabled();
    await act(async () => finish(null));
    expect(screen.getByRole("button", { name: /Start run/ })).toBeEnabled();
  });

  it("shows the backend's reason, not the raw Convex error", async () => {
    render(
      <SuiteRunReviewContent
        suite={suite}
        cases={cases}
        hostNamesById={new Map()}
        onStart={vi
          .fn()
          .mockRejectedValue(
            new ConvexError({ code: "X", message: "Pick a model first." }),
          )}
        onClose={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Start run/ }));
    expect(await screen.findByText("Pick a model first.")).toBeInTheDocument();
    expect(screen.queryByText(/CONVEX/)).not.toBeInTheDocument();
  });

  it("drops a failed start's error once the run is set up differently", async () => {
    render(
      <SuiteRunReviewContent
        suite={suite}
        cases={cases}
        hostNamesById={new Map()}
        onStart={vi.fn().mockRejectedValue(new Error("Model unavailable"))}
        onClose={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Start run/ }));
    expect(await screen.findByText("Model unavailable")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "More iterations" }),
    );
    expect(screen.queryByText("Model unavailable")).not.toBeInTheDocument();
  });

  it("blocks Start on a server the project no longer has", () => {
    render(
      <SuiteRunReviewContent
        suite={suite}
        cases={cases}
        hostNamesById={new Map()}
        onStart={vi.fn()}
        onClose={vi.fn()}
        preflight={{
          disconnected: [],
          removed: ["gone"],
          refused: [],
          disabledProviders: [],
          serverName: (ref) => ref,
        }}
      />,
    );
    expect(screen.getByRole("button", { name: /Start run/ })).toBeDisabled();
    expect(
      screen.getByText(/gone is no longer in this project/),
    ).toBeInTheDocument();
  });

  it("attempts the run with a disconnected server and reports a failure inline", async () => {
    const detail = "The server is unreachable.";
    const start = vi.fn().mockRejectedValue(
      new EvalServerConnectionError("Unable to start the run.", ["crm"], detail),
    );
    const close = vi.fn();
    const connect = vi.fn();
    render(
      <SuiteRunReviewContent
        suite={suite}
        cases={cases}
        hostNamesById={new Map()}
        onStart={start}
        onClose={close}
        preflight={{
          disconnected: ["crm"],
          serverNames: ["crm"],
          serverConnection: () => ({ connected: false }),
          removed: [],
          refused: [],
          disabledProviders: [],
          serverName: (ref) => ref,
          connect,
        }}
      />,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /Start run/ }));
    expect(start).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ throwOnFailure: true }),
    );
    expect(connect).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert")).toHaveTextContent("Unable to start the run.");
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toContain(screen.getByRole("alert"));
    expect(screen.queryByText(detail)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(connect).toHaveBeenCalledWith("crm");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("preserves launch recovery guidance and tracks connection retries per server", async () => {
    const reason = "Re-authenticate with CRM to run this suite.";
    const connect = vi.fn()
      .mockResolvedValueOnce("CRM still needs authorization.")
      .mockResolvedValueOnce(null);
    render(
      <SuiteRunReviewContent
        suite={{ ...suite, environment: { servers: ["crm", "billing"] } }}
        cases={cases}
        hostNamesById={new Map()}
        onStart={vi.fn().mockRejectedValue(
          new EvalServerConnectionError(reason, ["crm", "billing"]),
        )}
        onClose={vi.fn()}
        preflight={{
          disconnected: ["crm", "billing"],
          serverNames: ["crm", "billing"],
          serverConnection: () => ({ connected: false }),
          removed: [],
          refused: [],
          disabledProviders: [],
          serverName: (ref) => ref,
          connect,
        }}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Start run/ }));
    expect((await screen.findAllByRole("alert"))[0]).toHaveTextContent(reason);
    await userEvent.click(screen.getAllByRole("button", { name: "Connect" })[0]);
    await userEvent.click(screen.getAllByRole("button", { name: "Connect" })[1]);
    expect(connect.mock.calls).toEqual([["crm"], ["billing"]]);
    expect(screen.getByRole("alert")).toHaveTextContent("CRM still needs authorization.");
  });
});

describe("scopePreflightToEnvironments credits gate", () => {
  const REASON = "Out of MCPJam credits · resets in 3h";
  // env-locked runs a locked MCPJam model; env-byok runs the user's own key.
  const preflight = {
    disconnected: [],
    removed: [],
    refused: [],
    disabledProviders: [],
    outOfCreditsReason: null,
    outOfCreditsReasonForEnvironments: (ids: readonly string[]) =>
      ids.length > 0 && ids.every((id) => id === "env-locked") ? REASON : null,
  };

  it("blocks once only locked environments are picked", () => {
    expect(
      scopePreflightToEnvironments(preflight, ["env-locked", "env-byok"])
        .outOfCreditsReason,
    ).toBeNull();
    expect(
      scopePreflightToEnvironments(preflight, ["env-locked"])
        .outOfCreditsReason,
    ).toBe(REASON);
  });
});

describe("runPreflight while the organization requires its own keys", () => {
  // Each connection carries the backend's verdict; the sheet only reads it.
  const policy = {
    providers: [
      {
        id: "conn_anthropic",
        providerKey: "anthropic",
        enabled: true,
        hasSecret: true,
        policyEligibility: { eligible: true },
      },
      {
        id: "conn_router",
        providerKey: "openrouter",
        enabled: true,
        hasSecret: true,
        policyEligibility: {
          eligible: false,
          code: "org_keys_required" as const,
        },
      },
    ],
    aiKeyPolicy: { requireOrgKeys: true, revision: 1 },
  };

  it("groups the hosted target and missing judge until the organization offers a model", async () => {
    const manageModels = vi.fn();
    const onStart = vi.fn();
    const base = {
      serverRefs: ["crm"],
      servers: {},
      models: [{ model: "anthropic/claude-haiku-4.5", provider: "anthropic" }],
      judge: { kind: "default" } as const,
    };
    const review = (available: boolean, incompatible = false) => (
      <SuiteRunReviewContent
        suite={connectionSuite}
        cases={connectionCases}
        hostNamesById={new Map()}
        onStart={onStart}
        onClose={vi.fn()}
        preflight={{
          ...runPreflight({
            ...base,
            orgConfig: available || incompatible ? policy : { ...policy, providers: [] },
            noOrgModels: !available,
            modelPickerCanReplace: available,
          }),
          serverNames: ["crm"],
          serverConnection: () => ({ connected: false }),
          serverName: (ref) => ref,
          manageModels: incompatible ? undefined : manageModels,
          hasIncompatibleOrgModels: incompatible,
        }}
      />
    );
    const { rerender } = render(review(false));
    expect(screen.getByTestId("preflight-notice")).toHaveTextContent(
      "Set up an AI provider to run this suite",
    );
    expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Manage AI providers" }));
    expect(manageModels).toHaveBeenCalledOnce();

    rerender(review(false, true));
    expect(screen.getByText(/None of the organization’s models can run this suite/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Manage AI providers" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();

    rerender(review(true));
    expect(screen.getAllByTestId("preflight-notice")).toHaveLength(1);
    expect(
      screen.queryByRole("button", { name: "Manage AI providers" }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Choose an organization judge model in suite settings.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Start run" })).toBeDisabled();
    expect(onStart).not.toHaveBeenCalled();
  });

  it.each([false, true])("gives a case run the right judge recovery when configLocked is %s", async (configLocked) => {
    const onEditSettings = vi.fn();
    const onClose = vi.fn();
    render(
      <SuiteRunReviewContent
        suite={connectionSuite}
        cases={connectionCases}
        caseTitle="Example case"
        hostNamesById={new Map()}
        onStart={vi.fn()}
        onClose={onClose}
        onEditSettings={onEditSettings}
        configLocked={configLocked}
        preflight={{
          ...runPreflight({
            serverRefs: [],
            servers: {},
            models: [],
            orgConfig: policy,
            judge: { kind: "explicit", modelId: "openai/gpt-5-mini" },
            judgePickerCanReplace: true,
          }),
          serverName: (ref) => ref,
        }}
      />,
    );
    expect(screen.getByRole("button", { name: "Run test case" })).toBeDisabled();
    if (configLocked) {
      expect(screen.queryByRole("button", { name: /suite settings/i })).not.toBeInTheDocument();
      expect(screen.getByText(/Managed by CI/)).toBeVisible();
    } else {
      await userEvent.click(screen.getByRole("button", { name: "Open suite settings" }));
      expect(onClose).toHaveBeenCalledWith({ preserveDraft: true });
      expect(onEditSettings).toHaveBeenCalledOnce();
    }
  });

  it("still blocks launch until the editable target is replaced after the judge is fixed", () => {
    const preflight = runPreflight({
      serverRefs: [],
      servers: {},
      models: [{ model: "openai/gpt-5", provider: "openai" }],
      orgConfig: policy,
      modelPickerCanReplace: true,
    });
    expect(hasBlockingPreflight(preflight)).toBe(true);
    render(<RunPreflightNotices preflight={{ ...preflight, serverName: (ref) => ref }} />);
    expect(screen.queryByTestId("preflight-notice")).not.toBeInTheDocument();
  });

  it("blocks a hosted target, a personal-key target and a hosted judge", () => {
    const preflight = runPreflight({
      serverRefs: [],
      servers: {},
      models: [
        { model: "anthropic/claude-haiku-4.5", provider: "anthropic" },
        { model: "llama3.2:latest", provider: "ollama" },
        {
          model: "anthropic/claude-sonnet-4.5",
          provider: "anthropic",
          selection: {
            source: "org",
            connectionRef: { kind: "orgProvider", id: "conn_anthropic" },
          },
        },
        {
          model: "openai/gpt-4o",
          provider: "openrouter",
          selection: {
            source: "org",
            connectionRef: { kind: "orgProvider", id: "conn_router" },
          },
        },
      ],
      orgConfig: policy,
      judge: { kind: "explicit", modelId: "openai/gpt-5-mini" },
    });

    expect(preflight.disabledProviders).toEqual([]);
    expect(preflight.orgConfigProblems).toHaveLength(4);
    expect(preflight.orgConfigProblems!.join("\n")).toMatch(
      /anthropic\/claude-haiku-4\.5 is an MCPJam-provided model/,
    );
    expect(preflight.orgConfigProblems!.join("\n")).toMatch(
      /llama3\.2:latest runs on a personal or local key/,
    );
    expect(preflight.orgConfigProblems!.join("\n")).toMatch(
      /openai\/gpt-4o uses an organization provider connection that can't run it/,
    );
    expect(preflight.orgConfigProblems!.join("\n")).toMatch(
      /The judge is an MCPJam-provided model/,
    );
    expect(
      preflight.orgConfigProblems!.every((problem) =>
        problem.endsWith("Choose a model from an organization provider."),
      ),
    ).toBe(true);
    expect(hasBlockingPreflight(preflight)).toBe(true);
  });

  it("lets an eligible org model and an org judge through", () => {
    const preflight = runPreflight({
      serverRefs: [],
      servers: {},
      models: [
        {
          model: "anthropic/claude-sonnet-4.5",
          provider: "anthropic",
          selection: {
            source: "org",
            connectionRef: { kind: "orgProvider", id: "conn_anthropic" },
          },
        },
      ],
      orgConfig: policy,
      judge: {
        kind: "explicit",
        modelId: "anthropic/claude-sonnet-4.5",
        selection: {
          source: "org",
          connectionRef: { kind: "orgProvider", id: "conn_anthropic" },
        },
      },
    });
    expect(preflight.orgConfigProblems).toBeUndefined();
    expect(hasBlockingPreflight(preflight)).toBe(false);
  });

  it("blocks a case model saved as a bare id with no selection, even on an eligible connection's provider", () => {
    // The backend reads it as a legacy id and refuses it (`org_keys_required`):
    // only a saved org selection names the connection it runs on.
    const preflight = runPreflight({
      serverRefs: [],
      servers: {},
      models: [{ model: "claude-sonnet-4-5", provider: "anthropic" }],
      orgConfig: policy,
    });
    expect(preflight.orgConfigProblems).toEqual([
      "claude-sonnet-4-5 isn't saved with an organization provider connection, which this organization requires. Choose a model from an organization provider.",
    ]);
    expect(hasBlockingPreflight(preflight)).toBe(true);
  });

  it("follows the backend's verdict, and blocks a connection without one", () => {
    const models = [
      {
        model: "anthropic/claude-sonnet-4.5",
        provider: "anthropic",
        selection: {
          source: "org",
          connectionRef: { kind: "orgProvider", id: "conn_anthropic" },
        },
      },
    ];
    const anthropic = policy.providers[0]!;
    // The backend refuses this Anthropic connection: so does the sheet.
    const refused = runPreflight({
      serverRefs: [],
      servers: {},
      models,
      orgConfig: {
        ...policy,
        providers: [
          {
            ...anthropic,
            policyEligibility: {
              eligible: false,
              code: "org_keys_required" as const,
            },
          },
        ],
      },
    });
    expect(refused.orgConfigProblems).toHaveLength(1);
    expect(refused.orgConfigProblems![0]).toMatch(
      /uses an organization provider connection that can't run it/,
    );
    // An older backend sends no verdict: not eligible under the policy.
    const { policyEligibility: _verdict, ...noVerdict } = anthropic;
    expect(
      runPreflight({
        serverRefs: [],
        servers: {},
        models,
        orgConfig: { ...policy, providers: [noVerdict] },
      }).orgConfigProblems,
    ).toHaveLength(1);
    // The verdict never looks at keys: an eligible connection with no saved
    // key can't run the model either.
    expect(
      runPreflight({
        serverRefs: [],
        servers: {},
        models,
        orgConfig: {
          ...policy,
          providers: [{ ...anthropic, hasSecret: false }],
        },
      }).orgConfigProblems,
    ).toHaveLength(1);
  });

  const readyDefault = {
    ...policy,
    aiReadiness: {
      requireOrgKeys: true,
      features: [],
      eligibleConnectionIds: ["conn_anthropic"],
      operations: [
        { operation: "judge", status: "ready" },
        { operation: "agent_chat", modelKind: "default", status: "ready" },
      ],
    },
  };

  it("allows an unpicked judge with a ready organization default", () => {
    const preflight = runPreflight({
      serverRefs: [],
      servers: {},
      models: [],
      orgConfig: readyDefault,
      judge: { kind: "default" },
    });
    expect(hasBlockingPreflight(preflight)).toBe(false);
  });

  it("never replaces an explicit hosted judge with a ready organization default", () => {
    const preflight = runPreflight({
      serverRefs: [],
      servers: {},
      models: [],
      orgConfig: readyDefault,
      judge: { kind: "explicit", modelId: "openai/gpt-4o" },
    });
    expect(hasBlockingPreflight(preflight)).toBe(true);
  });

  it("blocks an unpicked judge when only explicit judging is ready", () => {
    const preflight = runPreflight({
      serverRefs: [],
      servers: {},
      models: [
        {
          model: "anthropic/claude-sonnet-4.5",
          provider: "anthropic",
          selection: {
            source: "org",
            connectionRef: { kind: "orgProvider", id: "conn_anthropic" },
          },
        },
      ],
      orgConfig: {
        ...readyDefault,
        aiReadiness: {
          ...readyDefault.aiReadiness,
          operations: [
            { operation: "judge", status: "ready" },
            { ...readyDefault.aiReadiness.operations[1], status: "unconfigured" },
          ],
        },
      },
      judge: { kind: "default" },
    });
    expect(preflight.orgConfigProblems).toEqual([CHOOSE_ORG_JUDGE_MODEL]);
    expect(CHOOSE_ORG_JUDGE_MODEL).toBe(
      "Choose a judge model from an organization provider.",
    );
    expect(hasBlockingPreflight(preflight)).toBe(true);
  });

  it("leaves the default judge alone with the policy off", () => {
    const preflight = runPreflight({
      serverRefs: [],
      servers: {},
      models: [],
      orgConfig: { ...policy, aiKeyPolicy: { requireOrgKeys: false } },
      judge: { kind: "default" },
    });
    expect(preflight.orgConfigProblems).toBeUndefined();
    expect(hasBlockingPreflight(preflight)).toBe(false);
  });

  it("reads the suite's judge only when grading is required", () => {
    // Grading is on and automatic by default, so untouched settings still
    // need a judge even when no model was chosen.
    expect(preflightJudgeOf({ judgeConfig: undefined })).toEqual({
      kind: "default",
    });
    expect(
      preflightJudgeOf({
        judgeConfig: { goalCompletion: { enabled: true, autoRun: true } },
      }),
    ).toEqual({ kind: "default" });
    expect(
      preflightJudgeOf({ judgeConfig: { goalCompletion: { autoRun: false } } }),
    ).toBeUndefined();
    expect(
      preflightJudgeOf({
        judgeConfig: { goalCompletion: { autoRun: false, role: "required" } },
      }),
    ).toEqual({ kind: "default" });
    expect(
      preflightJudgeOf({
        judgeConfig: {
          goalCompletion: {
            autoRun: true,
            judgeSelection: {
              modelId: "claude-sonnet-4-5",
              source: "org",
              connectionRef: { kind: "orgProvider", id: "conn_anthropic" },
            },
          },
        },
      } as never),
    ).toMatchObject({ kind: "explicit", modelId: "claude-sonnet-4-5" });
    expect(
      preflightJudgeOf({
        judgeConfig: {
          goalCompletion: { autoRun: true, judgeModel: "openai/gpt-5-mini" },
        },
      }),
    ).toEqual({
      kind: "explicit",
      modelId: "openai/gpt-5-mini",
      selection: null,
    });
    expect(
      preflightJudgeOf({
        judgeConfig: {
          goalCompletion: {
            role: "gating",
            enabled: false,
            judgeModel: "openai/gpt-5-mini",
          },
        },
      }),
    ).toBeUndefined();
  });

  it("renders the problems as blocking notices with the admin action", async () => {
    const manageModels = vi.fn();
    render(
      <RunPreflightNotices
        preflight={{
          disconnected: [],
          removed: [],
          refused: [],
          disabledProviders: [],
          orgConfigProblems: ["The judge is an MCPJam-provided model."],
          serverName: (ref) => ref,
          manageModels,
        }}
      />,
    );
    expect(
      screen.getByText("The judge is an MCPJam-provided model."),
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Manage AI providers" }),
    );
    expect(manageModels).toHaveBeenCalled();
  });
});

describe("an organization model chosen for an environment or matrix cell, under the policy", () => {
  // The org's own OpenAI connection and MCPJam's hosted model share the
  // canonical id `openai/gpt-5`; only the saved selection tells them apart.
  const strict = {
    providers: [
      {
        id: "conn_openai",
        providerKey: "openai",
        enabled: true,
        hasSecret: true,
        policyEligibility: { eligible: true },
      },
    ],
    aiKeyPolicy: { requireOrgKeys: true, revision: 1 },
  };
  const fallback = { provider: "none", model: "none" } as const;
  const orgGpt5 = {
    modelId: "openai/gpt-5",
    source: "org",
    connectionRef: { kind: "orgProvider", id: "conn_openai" },
    nativeModelId: "gpt-5",
    fallback,
  } as const;
  const hostedGpt5 = {
    modelId: "openai/gpt-5",
    source: "hosted",
    fallback,
  } as const;
  const suite = {
    _id: "suite",
    name: "S",
    environmentIds: ["env"],
  } as unknown as EvalSuite;

  // The real composition the run sheet uses: the plan's targets, through
  // `preflightTargets`, into `runPreflight`.
  const preflightFor = (
    input: Partial<Parameters<typeof preflightTargets>[0]>,
  ) =>
    runPreflight({
      ...preflightTargets({
        suite,
        cases: [],
        environments: [],
        hosts: [{ hostId: "claude", modelId: "anthropic/claude-sonnet-4-5" }],
        environmentServerRefs: [],
        ...input,
      }),
      servers: {},
      orgConfig: strict,
    });
  const MCPJAM_PROVIDED = /openai\/gpt-5 is an MCPJam-provided model/;

  it("lets a new matrix cell's eligible org choice through, and blocks a hosted choice of the same id", () => {
    const cell = (modelSelection: unknown) =>
      plannedPreflight([
        {
          stack: { hostId: "claude", modelId: "openai/gpt-5", modelSelection },
        },
      ] as never);

    const org = preflightFor({ targets: cell(orgGpt5).targets });
    expect(org.orgConfigProblems).toBeUndefined();
    expect(hasBlockingPreflight(org)).toBe(false);

    const hosted = preflightFor({ targets: cell(hostedGpt5).targets });
    expect(hosted.orgConfigProblems?.join("\n")).toMatch(MCPJAM_PROVIDED);
    expect(hasBlockingPreflight(hosted)).toBe(true);
  });

  it("carries a reused environment's own selection into its cell", () => {
    const plan = [
      {
        environmentId: "env",
        stack: { hostId: "claude", modelId: "openai/gpt-5" },
      },
    ] as never;
    const environments = [
      {
        environmentId: "env",
        modelId: "openai/gpt-5",
        modelSelection: orgGpt5 as never,
      },
    ];

    const org = preflightFor({
      targets: plannedPreflight(plan, environments).targets,
    });
    expect(org.orgConfigProblems).toBeUndefined();

    const hosted = preflightFor({
      targets: plannedPreflight(plan, [
        { ...environments[0]!, modelSelection: hostedGpt5 as never },
      ]).targets,
    });
    expect(hosted.orgConfigProblems?.join("\n")).toMatch(MCPJAM_PROVIDED);
  });

  it("carries an attached environment's selection when no cells are planned", () => {
    const environment = {
      environmentId: "env",
      hostId: "claude",
      modelId: "openai/gpt-5",
    };
    expect(
      preflightFor({
        environments: [{ ...environment, modelSelection: orgGpt5 }],
      }).orgConfigProblems,
    ).toBeUndefined();
    expect(
      preflightFor({
        environments: [{ ...environment, modelSelection: hostedGpt5 }],
      }).orgConfigProblems?.join("\n"),
    ).toMatch(MCPJAM_PROVIDED);
  });

  it("carries the client's selection to a cell that inherits the client's model", () => {
    const hostWith = (modelSelection: unknown) => [
      {
        hostId: "claude",
        modelId: "openai/gpt-5",
        modelSelection: modelSelection as never,
      },
    ];
    expect(
      preflightFor({
        targets: [{ hostId: "claude" }],
        hosts: hostWith(orgGpt5),
      }).orgConfigProblems,
    ).toBeUndefined();
    expect(
      preflightFor({
        targets: [{ hostId: "claude" }],
        hosts: hostWith(hostedGpt5),
      }).orgConfigProblems?.join("\n"),
    ).toMatch(MCPJAM_PROVIDED);
  });

  it("never carries a selection onto a model it was not saved for", () => {
    expect(
      preflightFor({
        targets: [
          {
            hostId: "claude",
            modelId: "openai/gpt-5",
            modelSelection: { ...orgGpt5, modelId: "openai/gpt-5-mini" },
          },
        ],
      }).orgConfigProblems?.join("\n"),
    ).toMatch(MCPJAM_PROVIDED);
  });

  it("reads the client's selection from an environment that inherits its model", () => {
    expect(
      readEnvironmentResolutions({
        env: {
          servers: [],
          hostId: "claude",
          modelSource: "host",
          effectiveModelId: "openai/gpt-5",
          effectiveModelSelection: orgGpt5,
        },
        "env-own": {
          servers: [],
          hostId: "codex",
          modelSource: "environment",
          effectiveModelId: "openai/gpt-5",
          effectiveModelSelection: orgGpt5,
        },
      }).hostModelSelections,
    ).toEqual({ claude: orgGpt5 });
  });
});

describe("Set up run — the backend's AI key policy refusal", () => {
  const suite = {
    _id: "suite",
    name: "Checkout",
    environment: { servers: [] },
  } as unknown as EvalSuite;
  const cases = [{ _id: "one", runs: 1, models: [] }] as unknown as EvalCase[];

  it("lists every problem the launch was refused for", async () => {
    render(
      <SuiteRunReviewContent
        suite={suite}
        cases={cases}
        hostNamesById={new Map()}
        onStart={vi.fn().mockRejectedValue(
          new ConvexError({
            code: "org_keys_required",
            message: "This organization requires its own provider keys…",
            problems: [
              {
                dependency: "target",
                label: "anthropic/claude-haiku-4.5",
                code: "org_keys_required",
                reason:
                  "anthropic/claude-haiku-4.5 is not a model from an organization provider. Choose a model from an organization provider.",
              },
              {
                dependency: "judge",
                label: "The judge",
                code: "org_keys_required",
                reason: "Choose a judge model from an organization provider.",
              },
            ],
          }),
        )}
        onClose={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: /Start run/ }));
    const list = await screen.findByTestId("ai-launch-problems");
    expect(list.querySelectorAll("li")).toHaveLength(2);
    expect(list).toHaveTextContent(
      "Model: anthropic/claude-haiku-4.5 is not a model from an organization provider.",
    );
    expect(list).toHaveTextContent(
      "Judge: Choose a judge model from an organization provider.",
    );
  });
});

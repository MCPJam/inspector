/**
 * Eval runs on the client page (HARN-266 PR 12): the run's one read of
 * `client-page-evals`, what a suite run records with it on and off (V14),
 * which iterations draw the page, and how they present their client through
 * PR 9's resolver, as the Playground does (V18).
 */
import { MCPClientManager } from "@mcpjam/sdk";
import { HARNESS_IDS } from "@mcpjam/sdk/host-config/internal";
import { PlatformApiClient } from "@mcpjam/sdk/platform";
import { getFunctionName } from "convex/server";
import { ConvexHttpClient } from "convex/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_PAGE_CAPABILITY, CLIENT_PAGE_VERSION } from "../../../../shared/client-page-version";
import {
  admitModelTools,
  modelToolOwner,
  modelToolPolicy,
} from "../../../../shared/client-presentation/model-tools";
import { resolveClientPresentation } from "../../../../shared/client-presentation/resolve";
import { HARNESS_CLIENT_PAGE_BUNDLE_HASH } from "../../../utils/browser-harness/HarnessPageBundle.generated";
import { resolveHostTools } from "../../../utils/built-in-tools/registry.js";
import { createBrowserSessionContext } from "../../browser-session-context.js";
import { ClientPageSetupError, SHARED_ORIGIN_REFUSAL } from "../../../utils/browser-harness/client-page-run";
import { runnerCapabilities } from "../runner-capabilities.js";
import { executeStepsWithClientControls } from "../shared-client-eval";
import { createStepExecutionState } from "../step-executor";

const { pageSwitch, sharedInterface, appsSwitch } = vi.hoisted(() => ({
  pageSwitch: vi.fn(),
  sharedInterface: vi.fn(),
  appsSwitch: vi.fn(),
}));
vi.mock("../../../utils/shared-client-rollout.js", () => ({
  clientPageEvalsEnabled: pageSwitch,
  sharedInterfaceEnabled: sharedInterface,
  sharedInterfaceAppsEnabled: appsSwitch,
}));

import {
  clientPageAppsEnabled,
  evalIterationClientPage,
  readEvalClientPageSwitch,
  readLocalEvalClientPageSwitch,
  startSuiteRunOnItsPage,
} from "../eval-client-page.js";

/** An eval's client: a ChatGPT-style host whose plugin setting turns off the OpenAI form claim it saved. */
const CLIENT = {
  hostStyle: "chatgpt",
  mcpProfile: {
    profileVersion: 1,
    apps: { pluginExtensions: { enabled: false } },
  },
  clientCapabilities: {
    elicitation: { form: {} },
    extensions: {
      "io.modelcontextprotocol/ui": {},
      "openai/elicitation": { form: {} },
    },
  },
  hostContext: { theme: "dark", locale: "fr-FR" },
};

beforeEach(() => {
  vi.clearAllMocks();
  pageSwitch.mockResolvedValue(true);
  sharedInterface.mockResolvedValue(true);
  appsSwitch.mockResolvedValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the run's one read of the switch", () => {
  it("draws the client page only where the shared interface it builds on is on too", async () => {
    await expect(readEvalClientPageSwitch("jwt")).resolves.toBe(true);
    expect(pageSwitch).toHaveBeenCalledWith("Bearer jwt");
    expect(sharedInterface).toHaveBeenCalledWith("Bearer jwt");

    sharedInterface.mockResolvedValue(false);
    await expect(readEvalClientPageSwitch("jwt")).resolves.toBe(false);
  });

  it("doesn't ask about the shared interface for a run off the client page", async () => {
    pageSwitch.mockResolvedValue(false);
    await expect(readEvalClientPageSwitch("jwt")).resolves.toBe(false);
    expect(sharedInterface).not.toHaveBeenCalled();
  });

  it("answers a run on this machine from the flag file alone, never PostHog", () => {
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify({ "client-page-evals": true, "shared-client-interface": true }));
    expect(readLocalEvalClientPageSwitch()).toBe(true);
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify({ "client-page-evals": true }));
    expect(readLocalEvalClientPageSwitch()).toBe(false);
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", "");
    expect(readLocalEvalClientPageSwitch()).toBe(false);
    expect(pageSwitch).not.toHaveBeenCalled();
  });

  it("reads each iteration's Apps flag for its launcher, or from the flag file on this machine", async () => {
    appsSwitch.mockResolvedValue(false);
    await expect(clientPageAppsEnabled("jwt")).resolves.toBe(false);
    expect(appsSwitch).toHaveBeenCalledWith("jwt");

    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify({ "plugin-extensions-enabled": true }));
    await expect(clientPageAppsEnabled("")).resolves.toBe(true);
    expect(appsSwitch).toHaveBeenCalledTimes(1);
  });
});

/** Starts a suite run against a backend double; returns what `startTestSuiteRun` received. */
async function startRun() {
  const convexClient = new ConvexHttpClient("https://evals.test");
  const mutation = vi.spyOn(convexClient, "mutation").mockResolvedValue({ runId: "run-1", testCases: [] });
  vi.spyOn(convexClient, "action").mockResolvedValue(undefined);
  const started = await startSuiteRunOnItsPage("jwt", { convexClient, suiteId: "suite-1" });
  const [fn, args] = mutation.mock.calls[0]!;
  expect(getFunctionName(fn as never)).toBe("testSuites:startTestSuiteRun");
  return { started, args: args as Record<string, unknown> };
}

describe("what a suite run records", () => {
  it("records the page among its runner capabilities with the switch on", async () => {
    const { started, args } = await startRun();
    expect(started).toMatchObject({ runId: "run-1", clientPage: true });
    expect(args.runnerCapabilities).toEqual([...runnerCapabilities(), CLIENT_PAGE_CAPABILITY]);
    expect(CLIENT_PAGE_CAPABILITY).toBe(`client-page:${CLIENT_PAGE_VERSION}`);
  });

  it("V14: records exactly today's capabilities with the switch off", async () => {
    pageSwitch.mockResolvedValue(false);
    const { started, args } = await startRun();
    expect(started.clientPage).toBe(false);
    expect(args.runnerCapabilities).toEqual([...runnerCapabilities()]);
    expect(args).not.toHaveProperty("clientPage");
  });
});

describe("which iterations draw the client page", () => {
  it("is none with the switch off", () => {
    expect(evalIterationClientPage({ suiteHostConfig: CLIENT, test: {} })).toBeUndefined();
    expect(evalIterationClientPage({ clientPage: false, suiteHostConfig: CLIENT, test: {} })).toBeUndefined();
  });

  it("is every iteration MCPJam's own loop runs, with no client or with one", () => {
    expect(evalIterationClientPage({ clientPage: true, suiteHostConfig: null, test: {} })).toBeDefined();
    expect(evalIterationClientPage({ clientPage: true, suiteHostConfig: CLIENT, test: {} })).toBeDefined();
  });

  it.each(HARNESS_IDS)("is never an iteration %s runs, whatever the switch says", (harness) => {
    expect(evalIterationClientPage({ clientPage: true, suiteHostConfig: { harness }, test: {} })).toBeUndefined();
    // A case's override that names a harness keeps its vendor's page too.
    expect(evalIterationClientPage({ clientPage: true, suiteHostConfig: CLIENT, test: { hostConfigOverride: { agentLoop: harness } } }))
      .toBeUndefined();
  });
});

describe("an iteration on the client page", () => {
  const page = () => evalIterationClientPage({ clientPage: true, suiteHostConfig: CLIENT, test: {} })!;

  it("gives its Apps the case's client: its profile, and its host context with the case's override over it", () => {
    expect(page().client).toEqual({
      mcpProfile: CLIENT.mcpProfile,
      hostContext: resolveClientPresentation(CLIENT, "evals").hostContext,
    });
    expect(page().client.hostContext).toMatchObject({ theme: "dark", locale: "fr-FR" });
    const overridden = evalIterationClientPage({
      clientPage: true,
      suiteHostConfig: CLIENT,
      test: { hostConfigOverride: { hostContext: { theme: "light" } } },
    })!;
    expect(overridden.client.hostContext).toMatchObject({ theme: "light", locale: "en-US" });
  });

  it("presents what the client presents in the Playground", () => {
    expect(page().mcpCapabilities).toEqual(resolveClientPresentation(CLIENT, "playground").mcpCapabilities);
    expect(page().mcpCapabilities).toEqual({
      elicitation: { form: {} },
      extensions: { "io.modelcontextprotocol/ui": {} },
    });
  });

  it("records the page's version and the bundle's hash", () => {
    expect(page().stamp).toEqual({ version: CLIENT_PAGE_VERSION, bundle: HARNESS_CLIENT_PAGE_BUNDLE_HASH });
  });

  it("keeps an eval run's own tools and drops a Playground tool and a swarm's", () => {
    const tools = {
      web_search: { _toolOwner: "client" },
      list_project_servers: { _toolOwner: "playground" },
      widget_tools: { _toolOwner: "run" },
      widget_call_tool: { _toolOwner: "run" },
      computer: { _toolOwner: "run" },
      search_flights: { _serverId: "flights" },
    };
    expect(Object.keys(page().admitTools(tools))).toEqual([
      "web_search",
      "widget_tools",
      "widget_call_tool",
      "search_flights",
    ]);
  });
});

// Building a workspace tool never calls the client.
const platformClient = new PlatformApiClient({
  baseUrl: "http://self.test/api/v1",
  getAuth: () => "token",
  fetch: async () => new Response(null, { status: 500 }),
});

describe("V18: the model's tool names in an eval run and in the Playground, same client", () => {
  it("match apart from the run's own tools and the Playground's App aliases, and no run gets a Playground tool", async () => {
    const builtInToolIds = ["web_search", "list_project_servers"];
    const ctx = { authHeader: "Bearer token", projectId: "project-1", mcpjamPlatformClient: platformClient };
    const serverTools = { search_flights: { _serverId: "flights" } };
    const playground: Record<string, unknown> = {
      ...serverTools,
      ...admitModelTools(resolveHostTools({ builtInToolIds }, ctx) ?? {}, modelToolPolicy("playground")).tools,
      app_1a2b3c4d: {},
    };
    // An eval turn merges the browser's tools over the prepared ones (`drive-*-eval-turn.ts`).
    const browser = await createBrowserSessionContext({
      model: "claude-sonnet-4-6",
      enableViewTools: true,
      mcpClientManager: new MCPClientManager(),
    });
    try {
      const run = page().admitTools({
        ...serverTools,
        ...resolveHostTools({ builtInToolIds }, ctx),
        ...browser.computerWidgetTools,
        ...browser.viewTools,
      });
      const runOnly = modelToolPolicy("evals").runOnly;
      const names = (tools: Record<string, unknown>, keep: (name: string) => boolean) =>
        Object.keys(tools).filter(keep).sort();

      expect(names(run, (name) => modelToolOwner(run[name]) === "run")).toEqual([...runOnly].sort());
      expect(names(run, (name) => !runOnly.includes(name))).toEqual(
        names(playground, (name) => !/^app_[0-9a-f]{8}$/.test(name) && modelToolOwner(playground[name]) !== "playground"),
      );
      expect(Object.keys(playground)).toContain("list_project_servers");
      expect(Object.keys(run)).not.toContain("list_project_servers");
    } finally {
      await browser.dispose();
    }
  });

  function page() {
    return evalIterationClientPage({ clientPage: true, suiteHostConfig: CLIENT, test: {} })!;
  }
});

describe("an iteration's client controls on the client page", () => {
  const browser = {
    startWorkspace: vi.fn(async () => undefined),
    performClientAction: vi.fn(async () => undefined),
    setActivePromptIndex: vi.fn(),
    setActiveAuthoredStepId: vi.fn(),
    setKeepWidgetsMountedForSteps: vi.fn(),
    replayInteractStep: vi.fn(async () => ({ ok: true })),
    evaluateWidgetAssertion: vi.fn(async () => ({ ok: true })),
    widgetRenderObservations: [],
    drainFollowUps: vi.fn(async () => []),
    listAppControls: vi.fn(async () => null),
    readAppText: vi.fn(async () => null),
    clickPersonaAppControl: vi.fn(async () => ({ ok: true })),
    typeInAppControl: vi.fn(async () => ({ ok: true })),
    protectSecrets: vi.fn(),
    scrubSecrets: (text: string) => text,
    runAppToolCallsIn: vi.fn(),
  };

  function run(options: { clientPage?: true; bearer?: string }) {
    const state = createStepExecutionState();
    return executeStepsWithClientControls({
      steps: [{ id: "p1", kind: "prompt", prompt: "Show me the board" }],
      state,
      browser,
      handlers: { onPrompt: async () => ({}), onToolCall: async () => ({}) },
    }, browser as never, {
      bearer: options.bearer ?? "jwt",
      eligible: true,
      ...(options.clientPage && { clientPage: options.clientPage }),
      hasSavedAnswers: false,
      host: undefined,
      servers: [{ id: "srv-1", name: "parts" }],
      requireToolApproval: false,
    });
  }

  it("keeps the run's read of the shared interface, and reads the Apps flag as each iteration starts", async () => {
    await run({ clientPage: true });
    expect(sharedInterface).not.toHaveBeenCalled();
    expect(appsSwitch).toHaveBeenCalledWith("jwt");
    expect(browser.startWorkspace).toHaveBeenCalledWith(expect.objectContaining({ discoverApps: true }));
  });

  it("shows a run on this machine its Apps' parts as the flag file says", async () => {
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify({ "plugin-extensions-enabled": true }));
    await run({ clientPage: true, bearer: "" });
    expect(appsSwitch).not.toHaveBeenCalled();
    expect(browser.startWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({ discoverApps: true }));
  });

  it("V14: off the client page, reads the shared interface per iteration, as today", async () => {
    sharedInterface.mockResolvedValue(false);
    browser.startWorkspace.mockClear();
    await run({});
    expect(sharedInterface).toHaveBeenCalledWith("jwt");
    expect(browser.startWorkspace).not.toHaveBeenCalled();
  });

  it("fails the iteration's setup, with why, when the client page can't start", async () => {
    browser.startWorkspace.mockRejectedValueOnce(new ClientPageSetupError(SHARED_ORIGIN_REFUSAL));
    await expect(run({ clientPage: true })).resolves.toMatchObject({
      iterationError: SHARED_ORIGIN_REFUSAL,
      setupFailure: true,
    });
  });
});

/**
 * A swarm run on the client page (HARN-266 PR 11c): the launch's one read of
 * its switch, which targets draw the page, and how a session there presents
 * its client through PR 9's resolver, as the Playground does (V18).
 */
import { MCPClientManager } from "@mcpjam/sdk";
import { HARNESS_IDS } from "@mcpjam/sdk/host-config/internal";
import { PlatformApiClient } from "@mcpjam/sdk/platform";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_PAGE_VERSION } from "../../../../shared/client-page-version";
import {
  admitModelTools,
  modelToolOwner,
  modelToolPolicy,
} from "../../../../shared/client-presentation/model-tools";
import { resolveClientPresentation } from "../../../../shared/client-presentation/resolve";
import { HARNESS_CLIENT_PAGE_BUNDLE_HASH } from "../../../utils/browser-harness/HarnessPageBundle.generated";
import { resolveHostTools } from "../../../utils/built-in-tools/registry.js";
import { createBrowserSessionContext } from "../../browser-session-context.js";
import type { PinnedHostExecutionSpec } from "../../swarm-agent.js";

const { pageSwitch, sharedInterface, createRun } = vi.hoisted(() => ({
  pageSwitch: vi.fn(),
  sharedInterface: vi.fn(),
  createRun: vi.fn(),
}));
vi.mock("../../../utils/shared-client-rollout.js", () => ({
  clientPageSwarmsEnabled: pageSwitch,
  sharedInterfaceEnabled: sharedInterface,
}));
vi.mock("../../swarm-agent.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../swarm-agent.js")>()),
  createJourneyRun: createRun,
}));

import {
  createJourneyRunOnItsPage,
  drawsClientPage,
  readClientPageSwitch,
  runClientPage,
} from "../run-client-page.js";

/** A client whose plugin setting turns off the OpenAI form claims it saved. */
const TARGET: PinnedHostExecutionSpec = {
  hostId: "host-1",
  hostName: "Client",
  hostConfigId: "config-1",
  modelId: "claude-sonnet-4-6",
  systemPrompt: "",
  requireToolApproval: false,
  serverIds: ["flights"],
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
};

beforeEach(() => {
  vi.clearAllMocks();
  pageSwitch.mockResolvedValue(true);
  sharedInterface.mockResolvedValue(true);
});

describe("the launch's read of the switch", () => {
  it("draws the client page only where the shared interface it builds on is on too", async () => {
    await expect(readClientPageSwitch("jwt", "swarms")).resolves.toBe(true);
    expect(pageSwitch).toHaveBeenCalledWith("Bearer jwt");
    expect(sharedInterface).toHaveBeenCalledWith("Bearer jwt");

    sharedInterface.mockResolvedValue(false);
    await expect(readClientPageSwitch("jwt", "swarms")).resolves.toBe(false);
  });

  it("doesn't ask about the shared interface for a run off the client page", async () => {
    pageSwitch.mockResolvedValue(false);
    await expect(readClientPageSwitch("jwt", "swarms")).resolves.toBe(false);
    expect(sharedInterface).not.toHaveBeenCalled();
  });

  it("creates the run with the answer, so the run records the page its runner draws", async () => {
    createRun.mockResolvedValue({ runId: "run-1" });
    const args = { projectId: "p", journeyRefId: "j", launchKey: "k" };

    await expect(
      createJourneyRunOnItsPage("https://convex.test", "jwt", args),
    ).resolves.toEqual({ runId: "run-1", clientPage: true });
    expect(createRun).toHaveBeenCalledWith("https://convex.test", "jwt", {
      ...args,
      clientPage: true,
    });
  });
});

describe("which targets draw the client page", () => {
  it("is every target MCPJam's own loop runs", () => {
    expect(drawsClientPage({})).toBe(true);
  });

  it.each(HARNESS_IDS)(
    "is never a target %s runs: the vendor's client draws its own page",
    (harness) => {
      expect(drawsClientPage({ harness })).toBe(false);
      expect(drawsClientPage({ agentLoop: harness })).toBe(false);
    },
  );
});

describe("a session on the client page", () => {
  it("advertises what the client presents, as the Playground's connections do", () => {
    const { mcpCapabilities } = runClientPage(TARGET, "swarms");
    expect(mcpCapabilities).toEqual(
      resolveClientPresentation(TARGET, "playground").mcpCapabilities,
    );
    // The plugin setting withholds the OpenAI form claim the client saved.
    expect(mcpCapabilities).toEqual({
      elicitation: { form: {} },
      extensions: { "io.modelcontextprotocol/ui": {} },
    });
  });

  it("gives its Apps the client's profile and presented host context", () => {
    expect(runClientPage(TARGET, "swarms").client).toEqual({
      mcpProfile: TARGET.mcpProfile,
      hostContext: resolveClientPresentation(TARGET, "swarms").hostContext,
    });
    // The run's snapshot pins no saved host context, so it gets the defaults.
    expect(runClientPage(TARGET, "swarms").client.hostContext).toMatchObject({
      theme: "light",
      locale: "en-US",
      timeZone: "UTC",
    });
  });

  it("stamps each turn with the page's version and the bundle's hash, within the backend's bounds", () => {
    const { stamp } = runClientPage(TARGET, "swarms");
    expect(stamp).toEqual({
      version: CLIENT_PAGE_VERSION,
      bundle: HARNESS_CLIENT_PAGE_BUNDLE_HASH,
    });
    expect(stamp.bundle).toMatch(/^sha256:[0-9a-f]{64}$/);
    // `parseClientPageStamp` drops a version past 64 characters or a bundle past 128.
    expect(stamp.version.length).toBeLessThanOrEqual(64);
    expect(stamp.bundle.length).toBeLessThanOrEqual(128);
  });

  it("keeps the run's own tools and drops a Playground tool", () => {
    const tools = {
      web_search: { _toolOwner: "client" },
      list_project_servers: { _toolOwner: "playground" },
      widget_tools: { _toolOwner: "run" },
      computer: { _toolOwner: "run" },
      search_flights: { _serverId: "flights" },
    };
    expect(Object.keys(runClientPage(TARGET, "swarms").admitTools(tools))).toEqual([
      "web_search",
      "widget_tools",
      "computer",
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

describe("V18: the model's tool names in a swarm run and in the Playground, same client", () => {
  it("match apart from the run's own tools and the Playground's App aliases, and no run gets a Playground tool", async () => {
    const builtInToolIds = ["web_search", "list_project_servers"];
    const ctx = {
      authHeader: "Bearer token",
      projectId: "project-1",
      mcpjamPlatformClient: platformClient,
    };
    const serverTools = { search_flights: { _serverId: "flights" } };
    // The Playground admits the client's built-ins under its own policy
    // (`managed-tools.ts`), and adds each rendered App's own tools.
    const playground: Record<string, unknown> = {
      ...serverTools,
      ...admitModelTools(
        resolveHostTools({ builtInToolIds }, ctx) ?? {},
        modelToolPolicy("playground"),
      ).tools,
      app_1a2b3c4d: {},
    };
    // A swarm session resolves the same built-ins as a run, then merges the
    // browser's own tools and admits them all (`runner.ts`).
    const browser = await createBrowserSessionContext({
      model: TARGET.modelId,
      enableComputerUse: true,
      enableViewTools: true,
      mcpClientManager: new MCPClientManager(),
      logScope: "sessionSimulation",
    });
    try {
      const run = runClientPage(TARGET, "swarms").admitTools({
        ...serverTools,
        ...resolveHostTools(
          { builtInToolIds },
          { ...ctx, isScenarioSession: true, isJourneySession: true },
        ),
        ...browser.computerWidgetTools,
        ...browser.viewTools,
      });
      const runOnly = modelToolPolicy("swarms").runOnly;
      const names = (tools: Record<string, unknown>, keep: (name: string) => boolean) =>
        Object.keys(tools).filter(keep).sort();

      // The run's own tools, which it records, and nothing else of its own.
      expect(names(run, (name) => modelToolOwner(run[name]) === "run")).toEqual(
        [...runOnly].sort(),
      );
      expect(names(run, (name) => !runOnly.includes(name))).toEqual(
        names(
          playground,
          (name) =>
            !/^app_[0-9a-f]{8}$/.test(name) &&
            modelToolOwner(playground[name]) !== "playground",
        ),
      );
      // The Playground's workspace tool is the Playground's alone.
      expect(Object.keys(playground)).toContain("list_project_servers");
      expect(Object.keys(run)).not.toContain("list_project_servers");
    } finally {
      await browser.dispose();
    }
  });
});

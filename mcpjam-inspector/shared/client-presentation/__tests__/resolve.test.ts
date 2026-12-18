import { describe, expect, it } from "vitest";
import { HARNESS_SURFACES } from "../../harness-descriptors";
import { resolveClientPresentation } from "../resolve";
import {
  admitModelTools,
  modelToolOwner,
  type PresentationSurface,
} from "../model-tools";

const client = {
  hostStyle: "chatgpt",
  harness: "codex",
  clientCapabilities: {
    elicitation: { form: {} },
    extensions: {
      "io.modelcontextprotocol/ui": {},
      "openai/elicitation": { form: {} },
    },
  },
  mcpProfile: { apps: { pluginExtensions: { enabled: false } } },
  hostContext: {
    theme: "dark",
    displayMode: "pip",
    availableDisplayModes: ["fullscreen", "inline"],
    locale: "fr-FR",
    timeZone: "Europe/Paris",
    platform: "desktop",
    deviceCapabilities: { touch: true },
    safeAreaInsets: { top: 12 },
    styles: { variables: { "--color-background-primary": "#fff" } },
  },
};

/** A tool of each owner, as the registry and the run modules tag them. */
const tools = {
  web_search: { _toolOrigin: "builtin", _toolOwner: "client" },
  list_project_servers: { _toolOrigin: "builtin", _toolOwner: "playground" },
  widget_tools: { _toolOrigin: "builtin", _toolOwner: "run" },
  widget_call_tool: { _toolOrigin: "builtin", _toolOwner: "run" },
  computer: { _toolOwner: "run" },
  finish_widget: { _toolOwner: "run" },
  // A server's tool carries no tag, so the policy leaves it alone.
  search_flights: { _serverId: "flights" },
};

const CLIENT_PAGE_AND_NO_SCREEN: PresentationSurface[] = [
  "user-testing",
  "guests",
  "api",
  "events",
];

function offered(surface: PresentationSurface) {
  const { modelTools } = resolveClientPresentation(client, surface);
  return admitModelTools(tools, modelTools);
}

describe("resolveClientPresentation", () => {
  it("gives the same client the same capabilities and host context on every surface", () => {
    const [first, ...rest] = HARNESS_SURFACES.map((surface) =>
      resolveClientPresentation(client, surface),
    );
    for (const presentation of rest) {
      expect(presentation.mcpCapabilities).toEqual(first.mcpCapabilities);
      expect(presentation.hostContext).toEqual(first.hostContext);
    }
  });

  it("advertises the client's capabilities, less the OpenAI form claims its plugin setting turns off", () => {
    expect(resolveClientPresentation(client, "api").mcpCapabilities).toEqual({
      elicitation: { form: {} },
      extensions: { "io.modelcontextprotocol/ui": {} },
    });
    const formsOn = {
      ...client,
      mcpProfile: {
        apps: {
          pluginExtensions: { enabled: true, capabilities: { forms: true } },
        },
      },
    };
    expect(resolveClientPresentation(formsOn, "api").mcpCapabilities).toEqual(
      client.clientCapabilities,
    );
  });

  it("leaves the SDK defaults to a client that declares no capabilities, and advertises nothing for an empty set", () => {
    expect(
      resolveClientPresentation(null, "events").mcpCapabilities,
    ).toBeUndefined();
    expect(
      resolveClientPresentation({ clientCapabilities: "none" }, "events")
        .mcpCapabilities,
    ).toBeUndefined();
    expect(
      resolveClientPresentation({ clientCapabilities: {} }, "events")
        .mcpCapabilities,
    ).toEqual({});
  });

  it("builds the host context from what the client saved, within its MCP Apps matrix", () => {
    expect(resolveClientPresentation(client, "swarms").hostContext).toEqual({
      theme: "dark",
      // `pip` is not a saved mode, so it clamps to the first saved one.
      displayMode: "fullscreen",
      availableDisplayModes: ["inline", "fullscreen"],
      locale: "fr-FR",
      timeZone: "Europe/Paris",
      platform: "desktop",
      deviceCapabilities: { touch: true },
      safeAreaInsets: { top: 12, right: 0, bottom: 0, left: 0 },
      styles: { variables: { "--color-background-primary": "#fff" } },
    });
  });

  it("falls back the way the renderer does when the client saved nothing", () => {
    expect(resolveClientPresentation({}, "evals").hostContext).toEqual({
      theme: "light",
      displayMode: "inline",
      availableDisplayModes: ["inline", "fullscreen", "pip"],
      locale: "en-US",
      timeZone: "UTC",
    });
  });

  it("drops saved insets for a host whose matrix sends none, and ignores a matrix that does not parse", () => {
    const noInsets = {
      hostContext: { safeAreaInsets: { top: 4, right: 4, bottom: 4, left: 4 } },
      mcpProfile: { apps: { mcpAppsOverrides: { safeAreaInsets: false } } },
    };
    expect(
      resolveClientPresentation(noInsets, "api").hostContext.safeAreaInsets,
    ).toBeUndefined();
    const unreadable = {
      ...noInsets,
      mcpProfile: { apps: { mcpAppsOverrides: { safeAreaInsets: "no" } } },
    };
    expect(
      resolveClientPresentation(unreadable, "api").hostContext.safeAreaInsets,
    ).toEqual({
      top: 4,
      right: 4,
      bottom: 4,
      left: 4,
    });
  });

  it.each(CLIENT_PAGE_AND_NO_SCREEN)(
    "offers no Playground tool on %s",
    (surface) => {
      expect(Object.keys(offered(surface).tools)).toEqual([
        "web_search",
        "search_flights",
      ]);
    },
  );

  it.each(["playground", "local"] as const)(
    "offers the Playground's tools on %s",
    (surface) => {
      expect(Object.keys(offered(surface).tools)).toEqual([
        "web_search",
        "list_project_servers",
        "search_flights",
      ]);
    },
  );

  it("offers run-only tools only on runs, and marks each for the run to record", () => {
    for (const surface of HARNESS_SURFACES) {
      if (surface === "evals" || surface === "swarms") continue;
      expect(offered(surface).runOnly).toEqual([]);
    }
    expect(offered("evals")).toEqual({
      tools: {
        web_search: tools.web_search,
        widget_tools: tools.widget_tools,
        widget_call_tool: tools.widget_call_tool,
        search_flights: tools.search_flights,
      },
      runOnly: ["widget_tools", "widget_call_tool"],
    });
    expect(offered("swarms").runOnly).toEqual([
      "widget_tools",
      "widget_call_tool",
      "computer",
      "finish_widget",
    ]);
    expect(Object.keys(offered("swarms").tools)).not.toContain(
      "list_project_servers",
    );
  });

  it("returns the same tool set when it keeps every tool", () => {
    const clientTools = {
      web_search: tools.web_search,
      search_flights: tools.search_flights,
    };
    expect(
      admitModelTools(
        clientTools,
        resolveClientPresentation(client, "api").modelTools,
      ).tools,
    ).toBe(clientTools);
  });

  it("reads only the owners it knows", () => {
    expect(modelToolOwner({ _toolOwner: "client" })).toBe("client");
    expect(modelToolOwner({ _toolOwner: "someone" })).toBeUndefined();
    expect(modelToolOwner(undefined)).toBeUndefined();
  });
});

import { describe, expect, it } from "vitest";
import { PlatformApiClient } from "@mcpjam/sdk/platform";
import {
  admitModelTools,
  modelToolOwner,
  modelToolPolicy,
} from "@/shared/client-presentation/model-tools";
import { registryToolOwner, resolveHostTools } from "../registry.js";
import {
  buildWidgetToolVerbs,
  WIDGET_TOOL_VERBS,
} from "../../../services/widget-tool-verbs.js";

// Building a workspace tool never calls the client.
const platformClient = new PlatformApiClient({
  baseUrl: "http://self.test/api/v1",
  getAuth: () => "token",
  fetch: async () => new Response(null, { status: 500 }),
});

describe("built-in tool owner tags", () => {
  it("tags the workspace tools as the Playground's and the rest as the client's", () => {
    expect(registryToolOwner("list_project_servers")).toBe("playground");
    expect(registryToolOwner("web_search")).toBe("client");
    expect(registryToolOwner("bash")).toBe("client");
    expect(registryToolOwner("browser_navigate")).toBe("client");
  });

  it("carries the tag on every tool the registry builds, beside its origin", () => {
    const tools = resolveHostTools(
      { builtInToolIds: ["web_search", "list_project_servers"] },
      {
        authHeader: "Bearer token",
        projectId: "project-1",
        mcpjamPlatformClient: platformClient,
      },
    );
    expect(tools?.web_search).toMatchObject({
      _toolOrigin: "builtin",
      _toolOwner: "client",
    });
    expect(modelToolOwner(tools?.list_project_servers)).toBe("playground");
    // A tester's model never gets the workspace tool the Playground's does.
    expect(
      Object.keys(
        admitModelTools(tools ?? {}, modelToolPolicy("user-testing")).tools,
      ),
    ).toEqual(["web_search"]);
    expect(
      admitModelTools(tools ?? {}, modelToolPolicy("playground")).tools,
    ).toBe(tools);
  });

  it("tags the run engines' fixed verbs as the run's own, keeping their origin", () => {
    const verbs = buildWidgetToolVerbs(() => {
      throw new Error("Listing the verbs never reaches the harness.");
    });
    expect(Object.keys(verbs)).toEqual(WIDGET_TOOL_VERBS);
    for (const verb of Object.values(verbs)) {
      expect(modelToolOwner(verb)).toBe("run");
      expect(verb).toMatchObject({ _toolOrigin: "builtin" });
    }
    // Only a run's surface keeps them.
    expect(
      Object.keys(admitModelTools(verbs, modelToolPolicy("swarms")).tools),
    ).toEqual(WIDGET_TOOL_VERBS);
    expect(
      Object.keys(admitModelTools(verbs, modelToolPolicy("playground")).tools),
    ).toEqual([]);
  });

  it("lists the run engines' fixed verbs as every run's run-only tools", () => {
    expect(modelToolPolicy("evals").runOnly).toEqual(WIDGET_TOOL_VERBS);
    expect(modelToolPolicy("swarms").runOnly).toEqual([
      ...WIDGET_TOOL_VERBS,
      "computer",
      "finish_widget",
    ]);
  });
});

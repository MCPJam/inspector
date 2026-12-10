import { MCPClientManager } from "@mcpjam/sdk";
import { expect, it, vi } from "vitest";

type StartJourneyRun = typeof import("../swarm-runner.js").startJourneyRun;
type StartOptions = Parameters<StartJourneyRun>[0];
type BrowserOptions = Parameters<
  typeof import("../../browser-session-context.js").createBrowserSessionContext
>[0];

interface Dependencies {
  startJourneyRun: StartJourneyRun;
  runnerOptions: () => StartOptions;
  personaDrivesOneTurn: () => void;
  fakeBrowserContext: () => unknown;
  setBrowserFactory: (factory: (options: BrowserOptions) => unknown) => void;
  beforeAssistantTurn: (callback: () => Promise<void>) => void;
}

export function registerSwarmNativeWidgetPolicyCases(
  dependencies: Dependencies,
): void {
  it("dispatches only declared tools on selected servers during the session", async () => {
    dependencies.personaDrivesOneTurn();
    const manager = new MCPClientManager();
    vi.spyOn(manager, "hasServer").mockReturnValue(true);
    const execute = vi.spyOn(manager, "executeTool").mockResolvedValue({
      content: [{ type: "text", text: "done" }],
    });
    const listTools = vi.spyOn(manager, "listTools").mockResolvedValue({
      tools: [{ name: "effectful", inputSchema: { type: "object" } }],
    });
    let callWidgetTool: BrowserOptions["callWidgetTool"];
    dependencies.setBrowserFactory((browserOptions) => {
      callWidgetTool = browserOptions.callWidgetTool;
      return dependencies.fakeBrowserContext();
    });
    dependencies.beforeAssistantTurn(async () => {
      if (!callWidgetTool) throw new Error("Expected a mounted App callback");
      await callWidgetTool("server-1", "effectful", { value: 1 });
      // A tool the App can't reach is unavailable, not waiting on an approver.
      for (const [serverId, toolName] of [["server-1", "undeclared"], ["unselected", "effectful"]]) {
        const result = await callWidgetTool(serverId, toolName, {});
        expect(result).toMatchObject({ isError: true });
        expect(result).not.toHaveProperty("mcpjamClientDenial");
      }
    });

    const options = dependencies.runnerOptions();
    options.managerFactory = async () => ({
      manager,
      connectedServerIds: ["server-1"],
      dispose: async () => {},
    });
    await dependencies.startJourneyRun(options);

    expect(execute).toHaveBeenCalledExactlyOnceWith(
      "server-1",
      "effectful",
      { value: 1 },
      { signal: expect.any(AbortSignal) },
    );
    const authorizationLookups = listTools.mock.calls
      .filter(([, , options]) => options?.cacheMode === "bypass")
      .map(([serverId]) => serverId);
    expect(authorizationLookups).toEqual(["server-1", "server-1"]);
  });

  it("fails closed for a restored App callback before native policy initialization", async () => {
    dependencies.personaDrivesOneTurn();
    const manager = new MCPClientManager();
    vi.spyOn(manager, "hasServer").mockReturnValue(true);
    const execute = vi.spyOn(manager, "executeTool").mockResolvedValue({
      content: [{ type: "text", text: "done" }],
    });
    const browser = dependencies.fakeBrowserContext();
    let earlyCall: Promise<unknown> | undefined;
    dependencies.setBrowserFactory((browserOptions) => {
      earlyCall = browserOptions.callWidgetTool?.("server-1", "effectful", {
        value: 1,
      });
      return browser;
    });
    const listTools = vi.spyOn(manager, "listTools").mockResolvedValue({
      tools: [{ name: "effectful", inputSchema: { type: "object" } }],
    });

    const options = dependencies.runnerOptions();
    options.managerFactory = async () => ({
      manager,
      connectedServerIds: ["server-1"],
      dispose: async () => {},
    });
    await dependencies.startJourneyRun(options);

    if (!earlyCall)
      throw new Error("Expected the restored App callback to run");
    await expect(earlyCall).resolves.toMatchObject({ isError: true });
    expect(execute).not.toHaveBeenCalled();
    expect(
      listTools.mock.calls.some(([, , options]) => options?.cacheMode === "bypass"),
    ).toBe(false);
  });
}

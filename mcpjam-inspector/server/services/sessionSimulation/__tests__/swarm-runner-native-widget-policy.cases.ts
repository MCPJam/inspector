import { MCPClientManager } from "@mcpjam/sdk";
import { jsonSchema, type ToolSet } from "ai";
import { expect, it, vi } from "vitest";

type ActionToolExecute = NonNullable<ToolSet[string]["execute"]>;
type ActionTool = ToolSet[string] & {
  _serverId: string;
  _mcpToolName: string;
};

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
  setPreparedTools: (tools: ToolSet) => void;
  setBrowserFactory: (factory: (options: BrowserOptions) => unknown) => void;
  browserOptions: () => BrowserOptions;
}

function actionTools(actionName: string, execute: ActionToolExecute): ToolSet {
  const actionTool = {
    inputSchema: jsonSchema({ type: "object" }),
    _serverId: "server-1",
    _mcpToolName: actionName,
    needsApproval: false,
    execute,
  } satisfies ActionTool;
  return { [`mcp__server_1__${actionName}`]: actionTool };
}

export function registerSwarmNativeWidgetPolicyCases(
  dependencies: Dependencies,
): void {
  it("routes mounted app server actions through the selected tool set", async () => {
    dependencies.personaDrivesOneTurn();
    const manager = new MCPClientManager();
    vi.spyOn(manager, "hasServer").mockReturnValue(true);
    const execute = vi.spyOn(manager, "executeTool").mockResolvedValue({
      content: [{ type: "text", text: "done" }],
    });
    const metadataExecute = vi.fn<ActionToolExecute>(async () => "unused");
    dependencies.setBrowserFactory(() => dependencies.fakeBrowserContext());
    dependencies.setPreparedTools(actionTools("effectful", metadataExecute));

    const options = dependencies.runnerOptions();
    options.managerFactory = async () => ({
      manager,
      connectedServerIds: ["server-1"],
      dispose: async () => {},
    });
    await dependencies.startJourneyRun(options);

    const browserOptions = dependencies.browserOptions();
    expect(browserOptions.callWidgetTool).toBeTypeOf("function");
    await browserOptions.callWidgetTool!("server-1", "effectful", { value: 1 });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(metadataExecute).not.toHaveBeenCalled();
    await browserOptions.callWidgetTool!("unselected", "effectful", {
      value: 1,
    });
    expect(execute).toHaveBeenCalledTimes(1);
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
    dependencies.setPreparedTools(
      actionTools(
        "effectful",
        vi.fn<ActionToolExecute>(async () => "unused"),
      ),
    );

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
  });

  it("does not let manager dispatch bypass the prepared selected-tool allowlist", async () => {
    dependencies.personaDrivesOneTurn();
    const manager = new MCPClientManager();
    vi.spyOn(manager, "hasServer").mockReturnValue(true);
    const execute = vi.spyOn(manager, "executeTool").mockResolvedValue({
      content: [{ type: "text", text: "done" }],
    });
    dependencies.setBrowserFactory(() => dependencies.fakeBrowserContext());
    dependencies.setPreparedTools(
      actionTools(
        "read_only",
        vi.fn<ActionToolExecute>(async () => "unused"),
      ),
    );

    const options = dependencies.runnerOptions();
    options.managerFactory = async () => ({
      manager,
      connectedServerIds: ["server-1"],
      dispose: async () => {},
    });
    await dependencies.startJourneyRun(options);

    await dependencies.browserOptions().callWidgetTool!(
      "server-1",
      "effectful",
      { value: 1 },
    );
    expect(execute).not.toHaveBeenCalled();
  });
}

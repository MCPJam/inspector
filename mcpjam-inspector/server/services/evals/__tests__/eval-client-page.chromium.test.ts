/**
 * Eval runs on the client page in real Chromium (HARN-266 PR 12), through the
 * eval engine `mcpjam test` runs, against the client-parts fixture server.
 * Each check is confirmed by what the fixture received, not by the page.
 *
 *   - V3: a scripted case answers a form and approves a gated write through
 *     the client's controls: one answer and one write, and none on denial.
 *   - V4: a case opens an App's settings and changes a value.
 *   - V5: a case @-mentions the server's resource.
 *   - V21: a single-turn case renders an App and calls its own tool in the
 *     same turn, and the deny and `view:` rules hold as they do today.
 *   - V22: the run's page has the client parts and no Playground tool names.
 *   - A recording made on today's page replays as it did (KES-1060's rule).
 *   - V14: off, a case runs on today's page and records nothing new.
 */
import {
  compileRecordedAppCase,
  type EvalSuiteFileCaseV2,
  type EvalSuiteFileToolPolicy,
} from "@mcpjam/sdk/contract";
import {
  MCPClientManager,
  loadEvalSuiteFile,
  type ResolvedEvalSuiteFileCase,
} from "@mcpjam/sdk";
import type { Locator, Page } from "playwright";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MockLanguageModelV4, simulateReadableStream } from "ai/test";
import { startClientPartsServer } from "../../../../test-servers/client-parts/server";
import { CLIENT_SURFACES, PLAYGROUND_TOOLS } from "../../../../shared/client-surfaces";
import {
  CLIENT_NAMED_PARTS,
  PLAYGROUND_TOOL_NAMES,
  PRODUCT_CHROME_NAMES,
  type RenderedName,
} from "../../../../shared/playground-tool-names";
import { CLIENT_PAGE_VERSION } from "../../../../shared/client-page-version";
import { isChromiumInstalled, McpAppBrowserHarness } from "../../../utils/mcp-app-browser-harness";
import { runSuiteFileCaseLocally } from "../local-run/run-case-locally";

const HAS_CHROMIUM = await isChromiumInstalled();

/** The flags a run on this machine reads from the flag file: the client page and the App parts it shows. */
const CLIENT_PAGE_ON = {
  "client-page-evals": true,
  "shared-client-interface": true,
  "plugin-extensions-enabled": true,
};
/** The client the cases run as: ChatGPT's style, whose Apps offer their entry points. */
const HOST = { hostStyle: "chatgpt" };

const cleanups: Array<() => Promise<void>> = [];
let manager: MCPClientManager;
/** Each model page's state after each scripted step, while the run still holds it. */
let pageStates: PageState[];
/** What each of the iteration's client decisions was made through. */
let decisions: string[];

interface PageState {
  clientPage: boolean;
  parts: Record<string, number>;
  forbidden: string[];
}

beforeEach(async () => {
  const server = await startClientPartsServer();
  cleanups.push(() => server.close());
  manager = new MCPClientManager({}, { lazyConnect: true });
  cleanups.push(() => manager.disconnectAllServers());
  await manager.connectToServer("parts", { url: server.url, timeout: 10_000 });
  pageStates = [];
  decisions = [];
  const step = McpAppBrowserHarness.prototype.runScriptedStep;
  const stepSpy = vi.spyOn(McpAppBrowserHarness.prototype, "runScriptedStep")
    .mockImplementation(async function (this: McpAppBrowserHarness, input) {
      const result = await step.call(this, input);
      const page = this["page"];
      if (page) pageStates.push(await readPage(page));
      return result;
    });
  // The separate decision page, where the script answers the client's controls.
  const decide = McpAppBrowserHarness.prototype.performClientAction;
  const decideSpy = vi.spyOn(McpAppBrowserHarness.prototype, "performClientAction")
    .mockImplementation(async function (this: McpAppBrowserHarness, action, signal) {
      await decide.call(this, action, signal);
      decisions.push(action.control.kind);
    });
  cleanups.push(async () => {
    stepSpy.mockRestore();
    decideSpy.mockRestore();
  });
});

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  vi.unstubAllEnvs();
});

type Named = { role?: Parameters<Page["getByRole"]>[0]; name: string | RegExp };

function find(scope: Page | Locator, { role, name }: Named): Locator {
  return role ? scope.getByRole(role, { name, exact: typeof name === "string" }) : scope.getByText(name, { exact: true });
}

/** How many of `named` show, less those inside the parts that list servers' and Apps' own names. */
async function count(page: Page, named: RenderedName): Promise<number> {
  let shown = await find(page, named).count();
  if (named.generic) for (const part of CLIENT_NAMED_PARTS) shown -= await find(find(page, part), named).count();
  return shown;
}

/** The client parts an eval run's page shows of the fixture, by role and name. */
const CLIENT_PARTS: Record<string, Named> = {
  sidebar: { role: "complementary", name: "App sidebar" },
  conversation: { role: "region", name: "Conversation" },
  composer: { role: "textbox", name: "Message…" },
  sidePanel: { role: "tablist", name: "Side panel" },
};

async function readPage(page: Page): Promise<PageState> {
  const allowed = new Set(CLIENT_SURFACES.evals.playgroundTools);
  const forbidden: string[] = [];
  for (const name of [
    ...PLAYGROUND_TOOLS.filter((tool) => !allowed.has(tool)).flatMap((tool) => PLAYGROUND_TOOL_NAMES[tool]),
    ...PRODUCT_CHROME_NAMES,
  ]) {
    if (await count(page, name)) forbidden.push(`${name.role ?? "text"} ${String(name.name)}`);
  }
  const parts: Record<string, number> = {};
  for (const [key, named] of Object.entries(CLIENT_PARTS)) parts[key] = await find(page, named).count();
  return { clientPage: (await page.locator("[data-client-page]").count()) > 0, parts, forbidden };
}

/** What the fixture recorded for one client part. */
async function received(part: string): Promise<Array<Record<string, unknown>>> {
  const result = await manager.executeTool("parts", "list_received", { part });
  return (result as { structuredContent: { records: Array<Record<string, unknown>> } }).structuredContent.records;
}

async function density(): Promise<string> {
  const result = await manager.executeTool("parts", "read_settings", {});
  return (result as { structuredContent: { values: { density: string } } }).structuredContent.values.density;
}

/** A suite file of one case; the loader validates the case, as `mcpjam test` does. */
function suiteCase(testCase: Record<string, unknown>): ResolvedEvalSuiteFileCase {
  // JSON is YAML, so the suite file is written as the object it is.
  const loaded = loadEvalSuiteFile(JSON.stringify({
    schemaVersion: "2",
    mode: "agentWorkflow",
    reportingMode: "standard",
    suite: { id: "s_client_page", name: "client page evals" },
    target: { servers: [{ name: "parts" }] },
    defaults: {
      judge: { enabled: false },
      model: "anthropic/claude-haiku-4.5",
      iterations: 1,
      passThreshold: 1,
      validity: {},
    },
    cases: [{ id: "c1", title: "client page case", ...testCase }],
  }));
  if (!loaded.ok) throw new Error(JSON.stringify(loaded.findings));
  return loaded.resolved.enabledCases[0]!;
}

/** A host click on a client control, by role and name, as a persona's click records it. */
function hostClick(id: string, role: string, name: string) {
  return {
    id,
    kind: "interact",
    toolName: "open_board",
    action: { kind: "click", target: { scope: "host", role: { role, name, exact: true } } },
  };
}

/** A model that is never asked: a scripted case runs no model turn. */
function unusedModel() {
  return new MockLanguageModelV4({
    doStream: async () => {
      throw new Error("A scripted case asked the model.");
    },
  });
}

/** What the engine reports for an iteration, as far as these checks read it. */
interface EngineIteration {
  status: string;
  passed: boolean;
  toolCalls: Array<{ toolName: string }>;
  metadata?: Record<string, unknown>;
}

async function runCase(
  testCase: ResolvedEvalSuiteFileCase,
  createModel: () => MockLanguageModelV4 = unusedModel,
  toolPolicy?: EvalSuiteFileToolPolicy,
): Promise<EngineIteration> {
  const result = await runSuiteFileCaseLocally({
    testCase,
    model: { id: "claude-haiku-4.5", provider: "anthropic" },
    createModel,
    manager,
    createClientManager: () => new MCPClientManager({}, { lazyConnect: true }),
    serverIds: ["parts"],
    hostConfig: HOST,
    ...(toolPolicy && { toolPolicy }),
  });
  expect(result.iterations).toHaveLength(1);
  return result.iterations[0]!;
}

const USAGE = {
  inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 2, text: 2, reasoning: undefined },
};
const finish = (unified: string) => ({ type: "finish", finishReason: { unified, raw: unified }, usage: USAGE });
const say = (text: string) => [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "t1" },
  { type: "text-delta", id: "t1", delta: text },
  { type: "text-end", id: "t1" },
  finish("stop"),
];
let callCount = 0;
const call = (toolName: string, input: Record<string, unknown>) => [
  { type: "stream-start", warnings: [] },
  { type: "tool-call", toolCallId: `call-${++callCount}`, toolName, input: JSON.stringify(input) },
  finish("tool-calls"),
];

/**
 * One turn that renders the tally App, lists its tools and calls its own
 * `read_tally` through `widget_call_tool`. Keeps each step's tool names.
 */
function tallyModel(toolsSeen: string[][]) {
  return new MockLanguageModelV4({
    doStream: async ({ prompt, tools }) => {
      const offered = (tools ?? []).map((tool) => tool.name).sort();
      toolsSeen.push(offered);
      const lastUser = prompt.map((message) => message.role).lastIndexOf("user");
      const results = prompt.slice(lastUser + 1).filter((message) => message.role === "tool");
      const viewId = /"viewId":"([^"]+)"/.exec(JSON.stringify(results).replace(/\\/g, ""))?.[1];
      const plan = [
        { toolName: "show_tally", input: {} },
        { toolName: "widget_tools", input: {} },
        ...(viewId ? [{ toolName: "widget_call_tool", input: { viewId, name: "read_tally", arguments: {} } }] : []),
      ];
      const next = plan[results.length];
      const chunks = next && offered.includes(next.toolName) ? call(next.toolName, next.input) : say("Done.");
      return { stream: simulateReadableStream({ chunks: chunks as never[] }) };
    },
  });
}

const TALLY_CASE = {
  steps: [{ id: "ask", kind: "prompt", prompt: "Show the tally and read it." }],
};

describe.skipIf(!HAS_CHROMIUM)("an eval run on the client page", () => {
  beforeEach(() => {
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify(CLIENT_PAGE_ON));
  });

  it("V4: opens an App's settings from a script and changes a value", async () => {
    const iteration = await runCase(suiteCase({
      steps: [
        hostClick("settings", "menuitem", "Settings"),
        hostClick("density", "option", "Card density: compact"),
      ],
    }));
    expect(iteration).toMatchObject({ status: "completed", passed: true });
    expect(await density()).toBe("compact");
    // The iteration records the page it drew beside `engineVersion`.
    expect(iteration.metadata).toMatchObject({
      clientPage: { version: CLIENT_PAGE_VERSION, bundle: expect.stringMatching(/^sha256:/) },
      engineVersion: expect.any(String),
    });
  }, 120_000);

  it("V5: @-mentions the server's resource from a script, and runs an App's quick action", async () => {
    const iteration = await runCase(suiteCase({
      steps: [
        // The composer's @-mention lists each server by the name the run's environment gives it.
        hostClick("mention", "option", "parts"),
        hostClick("quick", "button", "Add card"),
      ],
    }));
    expect(iteration).toMatchObject({ status: "completed", passed: true });
    expect(await received("mention-search")).toEqual([expect.objectContaining({ query: "" })]);
    expect(await received("quick-action")).toEqual([expect.objectContaining({ title: "Quick card" })]);
  }, 120_000);

  it.each(["approve", "deny"] as const)(
    "V3: answers the server's form and decides its gated write through the client's controls (%s)",
    async (approval) => {
      const answers: unknown[] = [];
      const execute = MCPClientManager.prototype.executeTool;
      const spy = vi.spyOn(MCPClientManager.prototype, "executeTool")
        .mockImplementation(async function (this: MCPClientManager, ...args: Parameters<MCPClientManager["executeTool"]>) {
          const result = await execute.apply(this, args);
          if (args[1] === "pick_priority") answers.push((result as { structuredContent?: unknown }).structuredContent);
          return result;
        });
      cleanups.push(async () => spy.mockRestore());
      const iteration = await runCase(suiteCase({
        inputAnswers: [{ tool: "pick_priority", action: "accept", content: { priority: "high" } }],
        steps: [
          { id: "ask", kind: "toolCall", serverName: "parts", toolName: "pick_priority", arguments: {}, expectedQuestions: 1 },
          { id: "send", kind: "toolCall", serverName: "parts", toolName: "send_report", arguments: { summary: "Weekly" }, approval },
        ],
      }));
      expect(iteration.status).toBe("completed");
      // The server received one answer, the saved one, made on the form's control.
      expect(answers).toEqual([{ action: "accept", content: { priority: "high" } }]);
      // One write once approved on the approval card, none once denied there.
      expect(await received("gated-write")).toHaveLength(approval === "approve" ? 1 : 0);
      expect(decisions).toEqual(["question", "approval"]);
    },
    120_000,
  );

  it("V21: renders an App and calls its own tool in the same turn, with an eval run's tools and none of the Playground's", async () => {
    const toolsSeen: string[][] = [];
    const iteration = await runCase(suiteCase(TALLY_CASE), () => tallyModel(toolsSeen));
    expect(iteration.status).toBe("completed");
    expect(iteration.toolCalls.map(({ toolName }) => toolName)).toEqual(["show_tally", "read_tally"]);
    expect(await received("app-tool-host")).toHaveLength(1);
    // Once the App showed, the model had the run's own verbs beside the server's tools.
    expect(toolsSeen.at(-1)).toEqual(expect.arrayContaining(["widget_call_tool", "widget_tools", "show_tally", "send_report"]));
    for (const names of toolsSeen) expect(names).not.toContain("list_project_servers");
  }, 120_000);

  it("V22: draws the client parts, and no Playground tool, on the run's page", async () => {
    // The model opens the board; a script's step then reads the page beside the conversation.
    const boardModel = () => new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        const opened = prompt.some((message) => message.role === "tool");
        const chunks = opened ? say("The board is open.") : call("open_board", {});
        return { stream: simulateReadableStream({ chunks: chunks as never[] }) };
      },
    });
    const iteration = await runCase(suiteCase({
      steps: [
        { id: "ask", kind: "prompt", prompt: "Open the board." },
        hostClick("quick", "button", "Add card"),
      ],
    }), boardModel);
    expect(iteration).toMatchObject({ status: "completed", passed: true });
    expect(await received("global-entry")).toHaveLength(1);
    const state = pageStates.at(-1)!;
    expect(state.clientPage).toBe(true);
    expect(state.parts).toEqual({ sidebar: 1, conversation: 1, composer: 1, sidePanel: 1 });
    expect(state.forbidden).toEqual([]);
  }, 120_000);
});

/**
 * A persona's clicks recorded on today's run page: Back to chat, Show app,
 * then the App's own button. Compiled as `compile_recorded_app_case` does.
 */
function recordedBoardCase(): EvalSuiteFileCaseV2 {
  const click = (stepIndex: number, target: { role: string; name: string; scope?: "host" }) => ({
    toolCallId: "recorded-call", stepIndex, action: "left_click", actor: "persona" as const, ok: true, target,
  });
  return compileRecordedAppCase({
    id: "c1",
    title: "a recorded board",
    openingCall: { toolCallId: "recorded-call", serverName: "parts", toolName: "open_board", arguments: {} },
    actions: [
      click(0, { role: "button", name: "Back to chat", scope: "host" }),
      click(1, { role: "button", name: "Show app", scope: "host" }),
      click(2, { role: "button", name: "Press the board button" }),
    ],
    assertions: [{ kind: "widgetToolCalled", toolName: "open_board", calledToolName: "record_app_click" }],
  });
}

describe.skipIf(!HAS_CHROMIUM)("a recording made on today's run page", () => {
  it.each([
    ["off", {}],
    ["on", CLIENT_PAGE_ON],
  ] as const)("replays with its original targets with the switch %s", async (_switch, flags) => {
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify(flags));
    const iteration = await runCase(suiteCase(recordedBoardCase()));
    expect(iteration).toMatchObject({ status: "completed", passed: true });
    expect(await received("app-click")).toEqual([expect.objectContaining({ app: "board" })]);
    expect(pageStates.at(-1)!.clientPage).toBe(Object.keys(flags).length > 0);
  }, 120_000);
});

describe.skipIf(!HAS_CHROMIUM)("V14: with the switch off", () => {
  beforeEach(() => {
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify({ "shared-client-interface": true, "plugin-extensions-enabled": true }));
  });

  it("runs on today's page and records no client page", async () => {
    const toolsSeen: string[][] = [];
    const iteration = await runCase(suiteCase(TALLY_CASE), () => tallyModel(toolsSeen));
    expect(iteration.status).toBe("completed");
    expect(iteration.toolCalls.map(({ toolName }) => toolName)).toEqual(["show_tally", "read_tally"]);
    expect(iteration.metadata).not.toHaveProperty("clientPage");
    expect(toolsSeen.at(-1)).toEqual(expect.arrayContaining(["widget_call_tool", "widget_tools", "show_tally"]));
  }, 120_000);
});

describe.skipIf(!HAS_CHROMIUM)("V21: an eval run's tool rules", () => {
  /** The case's outcome under `toolPolicy`, with the switch as `flags` set it. */
  async function outcome(flags: Record<string, boolean>, toolPolicy: EvalSuiteFileToolPolicy) {
    vi.stubEnv("MCPJAM_FEATURE_FLAGS", JSON.stringify(flags));
    const iteration = await runCase(suiteCase(TALLY_CASE), () => tallyModel([]), toolPolicy);
    return {
      status: iteration.status,
      passed: iteration.passed,
      toolCalls: iteration.toolCalls.map(({ toolName }) => toolName),
      policyBlocks: (iteration.metadata?.policyBlocks as Array<{ toolName?: string }> | undefined)?.map(({ toolName }) => toolName),
    };
  }

  it.each([["widget_call_tool"], ["view:read_tally"]])("hold a deny of %s as they do today", async (denied) => {
    const policy = { mode: "default" as const, deny: [denied] };
    const today = await outcome({}, policy);
    const onThePage = await outcome(CLIENT_PAGE_ON, policy);
    expect(onThePage).toEqual(today);
    // The App's own tool never ran, on either page.
    expect(today.toolCalls).not.toContain("read_tally");
  }, 240_000);
});

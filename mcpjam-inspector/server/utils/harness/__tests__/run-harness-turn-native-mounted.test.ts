import { describe, expect, it, vi } from "vitest";
import type { HarnessV1 } from "@ai-sdk/harness";
import { jsonSchema, type ToolSet } from "ai";
import { build } from "esbuild";
import { buildWidgetToolVerbs } from "../../../services/widget-tool-verbs.js";
import {
  createPersonaClientDriver,
  createPersonaWidgetToolCallPolicy,
} from "../../../services/sessionSimulation/persona-client-driver.js";
import {
  isChromiumInstalled,
  McpAppBrowserHarness,
} from "../../mcp-app-browser-harness.js";
import { resolveBrowserHostCapabilities } from "../../browser-host-capabilities.js";
import {
  ACTION_WIDGET,
  createScriptedHarness,
  isRecord,
  sandboxProvider,
} from "./fixtures/native-mounted-harness.js";
import type {
  HarnessSandboxProvider,
  ScriptedCall,
  ScriptedSubmission,
} from "./fixtures/native-mounted-harness.js";
import { nativeMountedOptions as options } from "./fixtures/native-mounted-harness-options.js";

type FixtureState = {
  harness: HarnessV1 | undefined;
  sandbox: HarnessSandboxProvider | undefined;
};

const fixtureState = vi.hoisted(() => {
  const state: FixtureState = { harness: undefined, sandbox: undefined };
  return state;
});

vi.mock("../registry.js", () => ({
  buildBrokerDummyAuth: vi.fn(() => ({
    anthropic: {
      apiKey: "",
      authToken: "mcpjam-broker-dummy",
      baseUrl: "https://broker.example",
    },
  })),
  getHarnessAdapter: vi.fn(() => ({
    id: "claude-code",
    displayName: "Claude Code",
    defaultPermissionMode: "allow-all",
    supportsNativeToolApproval: true,
    supportsMcpToolApproval: true,
    skills: { writeFolder: ".claude/skills", readFolders: [".claude/skills"] },
    supportsSkills: false,
    modelAccess: "broker",
    mcpDelivery: "harness",
    mcpNativeDelivery: "sandbox-files",
    deliverMcpServers: vi.fn(async () => {}),
    supportsModel: vi.fn(() => true),
    createHarness: vi.fn(() => fixtureState.harness!),
    listBuiltinTools: () => [{ key: "bash" }],
    parseToolName: vi.fn((toolName: string) => ({
      toolName: toolName.replace(/^mcp__srv-a__/, ""),
      ...(toolName.startsWith("mcp__srv-a__") ? { serverId: "srv-a" } : {}),
    })),
  })),
}));

vi.mock("../resolve-sandbox.js", () => ({
  resolveHarnessSandbox: vi.fn(async () => ({
    computerId: "computer-1",
    sandboxId: "sandbox-1",
  })),
}));

vi.mock("../sandbox-provider-factory.js", () => ({
  createHarnessSandboxProvider: vi.fn(() => fixtureState.sandbox!),
}));

vi.mock("../runtime-skills.js", () => ({
  fetchRuntimeSkills: vi.fn(async () => ({ ok: true, skills: [] })),
  skillsFingerprint: vi.fn(() => "empty-skills"),
}));

vi.mock("../harness-proxy-token-client.js", () => ({
  fetchHarnessProxyTokens: vi.fn(async () => ({
    ok: true,
    tokens: { "srv-a": "bare-token" },
  })),
}));

vi.mock("../reconcile-skill-dirs.js", () => ({
  reconcileSkillDirs: vi.fn(async () => {}),
}));

vi.mock("../harness-session-state.js", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../harness-session-state.js")>();
  return {
    ...actual,
    claimHarnessSessionState: vi.fn(async () => ({
      ok: true,
      leaseId: "lease-1",
      stateVersion: 1,
      state: null,
      fingerprintChanged: false,
    })),
    commitHarnessSessionState: vi.fn(async () => true),
    heartbeatHarnessSessionState: vi.fn(async () => "ok"),
    releaseHarnessSessionState: vi.fn(async () => {}),
  };
});

vi.mock("../harness-model-broker.js", () => ({
  revokeHarnessModelBroker: vi.fn(async () => {}),
  startHarnessModelBroker: vi.fn(async () => ({
    ok: true,
    proxyBaseUrl: "https://broker.example",
  })),
}));

vi.mock("../harness-box-reservation.js", () => ({
  reserveHarnessBox: vi.fn(async () => ({ ok: true })),
  releaseHarnessBoxReservation: vi.fn(async () => ({ ok: true })),
}));

import { runHarnessTurn } from "../run-harness-turn.js";

const HAS_CHROMIUM = await isChromiumInstalled();

async function runMountedScenario(
  mode: "unprotected" | "denied" | "unanswered" | "unavailable" | "off",
  includeStaleCall = false,
  hostCapabilities?: Record<string, unknown>,
) {
  const bundled = await build({
    stdin: {
      contents: ACTION_WIDGET,
      sourcefile: "mounted-action.tsx",
      loader: "tsx",
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    logLevel: "silent",
  });
  const html = `<!doctype html><html><body><script>${bundled.outputFiles[0]!.text}</script></body></html>`;
  const controller = new AbortController();
  const requireToolApproval =
    mode === "denied" || mode === "unanswered" || mode === "unavailable";
  const inputSchema = {
    type: "object" as const,
    properties: { value: { type: "number" as const } },
  };
  const tools = {
    effectful: {
      inputSchema: jsonSchema(inputSchema),
      _serverId: "srv-a",
      _mcpToolName: "effectful",
      needsApproval: true,
      execute: async () => ({ content: [{ type: "text", text: "done" }] }),
    },
  } satisfies ToolSet;
  const dispatch = vi.fn(
    async (
      serverId: string,
      toolName: string,
      input: Record<string, unknown>,
    ) => ({
      content: [
        {
          type: "text" as const,
          text: `dispatched:${serverId}:${toolName}:${String(input.value)}`,
        },
      ],
    }),
  );
  const approvalChoice = vi.fn(async () =>
    mode === "denied" ? '{"action":"deny"}' : "",
  );
  const driver =
    mode === "denied" || mode === "unanswered"
      ? createPersonaClientDriver({
          choose: approvalChoice,
          turnSignal: () => controller.signal,
        })
      : undefined;
  const appCall = createPersonaWidgetToolCallPolicy({
    manager: {
      listTools: async () => ({
        tools: [{ name: "effectful", inputSchema }],
      }),
    },
    selectedServerIds: ["srv-a"],
    driver,
    requireToolApproval,
    turnSignal: () => controller.signal,
  });
  const appAction = vi.fn(
    async (
      serverId: string,
      toolName: string,
      input: Record<string, unknown>,
    ) =>
      mode === "unprotected"
        ? dispatch(serverId, toolName, input)
        : appCall(serverId, toolName, input, dispatch),
  );
  const browser = new McpAppBrowserHarness({
    enableViewTools: true,
    callTool: appAction,
    readResource: async () => ({ contents: [] }),
    ...(hostCapabilities ? { hostCapabilities } : {}),
    budgets: {
      renderTimeoutMs: 3000,
      settleTimeoutMs: 3000,
      paintTimeoutMs: 3000,
    },
  });
  let currentViewId: string | undefined;
  let discoveredToolNames: string[] = [];
  const submissions: ScriptedSubmission[] = [];
  const calls: ScriptedCall[] = [
    { name: "open_app", input: () => ({}) },
    { name: "widget_tools", input: () => ({}) },
    {
      name: "widget_call_tool",
      input: () => {
        if (!currentViewId)
          throw new Error("Discovery did not return a view id");
        return { viewId: currentViewId, name: "submit", arguments: {} };
      },
    },
    ...(includeStaleCall
      ? [
          {
            name: "widget_call_tool",
            input: () => ({
              viewId: "stale-view",
              name: "submit",
              arguments: {},
            }),
          },
        ]
      : []),
  ];
  const harness = createScriptedHarness(calls, submissions, (result) => {
    if (
      !isRecord(result) ||
      typeof result.viewId !== "string" ||
      !Array.isArray(result.tools)
    ) {
      throw new Error("widget_tools returned no mounted view or tool list");
    }
    currentViewId = result.viewId;
    discoveredToolNames = result.tools.flatMap((tool) =>
      isRecord(tool) && typeof tool.name === "string" ? [tool.name] : [],
    );
  });
  fixtureState.harness = harness;
  fixtureState.sandbox = sandboxProvider;
  const widgetTools = buildWidgetToolVerbs(() => browser);
  const builtInTools = {
    open_app: {
      inputSchema: jsonSchema({ type: "object" }),
      needsApproval: false,
      execute: async () =>
        browser.renderWidget({
          toolCallId: "open-mounted-app",
          toolName: "open_app",
          serverId: "srv-a",
          html,
          keepMounted: true,
        }),
    },
    ...widgetTools,
  } satisfies ToolSet;
  const engineErrors: unknown[] = [];

  try {
    await runHarnessTurn(
      options({
        tools,
        builtInTools,
        requireToolApproval,
        abortSignal: controller.signal,
        onEngineError: (error: unknown) => engineErrors.push(error),
      }),
      "none",
    );
    return {
      appAction,
      approvalChoice,
      approvalReceipts: driver?.takeReceipts() ?? [],
      dispatch,
      discoveredToolNames,
      submissions,
      engineErrors,
    };
  } finally {
    controller.abort();
    await browser.dispose();
  }
}

function expectCompletedTurn(
  result: Awaited<ReturnType<typeof runMountedScenario>>,
  submissionCount: number,
  appActionCallCount = 1,
) {
  expect(result.discoveredToolNames).toContain("submit");
  expect(result.engineErrors).toEqual([]);
  expect(result.submissions).toHaveLength(submissionCount);
  expect(result.submissions[2]).toMatchObject({ toolCallId: "native-call-2" });
  expect(result.submissions[2]?.output).toBeDefined();
  expect(result.appAction).toHaveBeenCalledTimes(appActionCallCount);
}

describe("runHarnessTurn with native mounted widget tools", () => {
  it.skipIf(!HAS_CHROMIUM)(
    "runs App actions through the real HarnessAgent and browser driver",
    async () => {
      const beforeGate = await runMountedScenario("unprotected");
      expectCompletedTurn(beforeGate, 3);
      expect(beforeGate.dispatch).toHaveBeenCalledTimes(1);
      expect(beforeGate.approvalChoice).not.toHaveBeenCalled();

      const denied = await runMountedScenario("denied");
      expectCompletedTurn(denied, 3);
      expect(denied.approvalChoice).toHaveBeenCalledTimes(1);
      expect(denied.approvalReceipts).toMatchObject([
        { kind: "approval", outcome: "denied" },
      ]);
      expect(denied.dispatch).not.toHaveBeenCalled();

      const unanswered = await runMountedScenario("unanswered");
      expectCompletedTurn(unanswered, 3);
      expect(unanswered.approvalChoice).toHaveBeenCalledTimes(1);
      expect(unanswered.approvalReceipts).toMatchObject([
        { kind: "approval", outcome: "invalid" },
      ]);
      expect(unanswered.dispatch).not.toHaveBeenCalled();

      const unavailable = await runMountedScenario("unavailable");
      expectCompletedTurn(unavailable, 3);
      expect(unavailable.approvalChoice).not.toHaveBeenCalled();
      expect(unavailable.approvalReceipts).toEqual([]);
      expect(unavailable.dispatch).not.toHaveBeenCalled();

      const approvalOff = await runMountedScenario("off", true);
      expectCompletedTurn(approvalOff, 4);
      expect(approvalOff.dispatch).toHaveBeenCalledTimes(1);
      expect(approvalOff.dispatch).toHaveBeenCalledWith("srv-a", "effectful", {
        value: 1,
      });
      expect(approvalOff.submissions[2]?.output).toMatchObject({
        content: [
          {
            text: JSON.stringify({
              content: [{ type: "text", text: "dispatched:srv-a:effectful:1" }],
            }),
          },
        ],
      });
      expect(approvalOff.submissions[3]?.isError).toBe(true);
    },
    120_000,
  );

  it.skipIf(!HAS_CHROMIUM)(
    "returns a method-unavailable result when the profile disables serverTools",
    async () => {
      const hostCapabilities = resolveBrowserHostCapabilities({
        hostStyle: "claude",
        mcpProfile: { apps: { mcpAppsOverrides: { serverTools: false } } },
      });
      expect(hostCapabilities).toBeDefined();
      expect(hostCapabilities).not.toHaveProperty("serverTools");

      const refused = await runMountedScenario("off", false, hostCapabilities);
      expectCompletedTurn(refused, 3, 0);
      expect(refused.dispatch).not.toHaveBeenCalled();
      expect(refused.submissions[2]?.output).toMatchObject({
        content: [{ type: "text", text: "MCP error -32601: Method not found" }],
        isError: true,
      });
    },
    120_000,
  );
});

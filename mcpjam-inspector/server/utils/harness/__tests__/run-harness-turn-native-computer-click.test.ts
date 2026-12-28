import { describe, expect, it, vi } from "vitest";
import type { HarnessV1 } from "@ai-sdk/harness";
import type { ModelMessage } from "@ai-sdk/provider-utils";
import { MCPClientManager } from "@mcpjam/sdk";
import type { ToolPolicySnapshot } from "@mcpjam/sdk/contract";
import { jsonSchema, type ToolSet } from "ai";
import { build } from "esbuild";
import { buildComputerUseTools } from "../../computer-use-tool.js";
import {
  DEFAULT_VIEWPORT,
  isChromiumInstalled,
  McpAppBrowserHarness,
} from "../../mcp-app-browser-harness.js";
import {
  createPersonaClientDriver,
  createPersonaWidgetToolCallPolicy,
} from "../../../services/sessionSimulation/persona-client-driver.js";
import {
  COMPUTER_CLICK_WIDGET,
  createScriptedHarness,
  sandboxProvider,
} from "./fixtures/native-mounted-harness.js";
import type {
  HarnessSandboxProvider,
  ScriptedCall,
  ScriptedSubmission,
} from "./fixtures/native-mounted-harness.js";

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

const snapshot: ToolPolicySnapshot = {
  mode: "default",
  denied: {},
  known: ["effectful"],
  unknownTool: "deny",
};

type RunHarnessTurnOptions = Parameters<typeof runHarnessTurn>[0];

function options(
  overrides: Partial<RunHarnessTurnOptions> = {},
): RunHarnessTurnOptions {
  const { tools = {}, mcpClientManager, ...rest } = overrides;
  const messages: ModelMessage[] = [
    { role: "user", content: "Click the mounted App" },
  ];
  return {
    messages,
    tools,
    modelId: "anthropic/claude-sonnet-4-6",
    provider: "anthropic",
    systemPrompt: "You are Claude Code.",
    authHeader: "Bearer test",
    projectId: "project-1",
    mcpClientManager: mcpClientManager ?? new MCPClientManager(),
    selectedServers: ["srv-a"],
    requireToolApproval: false,
    sourceType: "swarm",
    harness: "claude-code",
    journeyRunId: "journey-run-1",
    hostId: "claude-code",
    chatSessionId: "chat-session-1",
    harnessToolPolicy: { "srv-a": snapshot },
    harnessMcpProxy: {
      plane: "web-authorized",
      mode: "direct",
      publicBaseUrl: "https://mcpjam.example",
    },
    ...rest,
  };
}

const HAS_CHROMIUM = await isChromiumInstalled();

describe("runHarnessTurn computer action", () => {
  it.skipIf(!HAS_CHROMIUM)(
    "gates a mounted App click through persona approval",
    async () => {
      const bundled = await build({
        stdin: {
          contents: COMPUTER_CLICK_WIDGET,
          sourcefile: "computer-click.tsx",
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
      for (const mode of [
        "denied",
        "unanswered",
        "unavailable",
        "off",
      ] as const) {
        const controller = new AbortController();
        const dispatch = vi.fn(
          async (
            serverId: string,
            toolName: string,
            args: Record<string, unknown>,
          ) => ({
            content: [
              {
                type: "text" as const,
                text: `${serverId}:${toolName}:${String(args.value)}`,
              },
            ],
          }),
        );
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
        const approvalChoice = vi.fn(async () =>
          mode === "denied" ? '{"action":"deny"}' : "",
        );
        const driver =
          mode === "unavailable"
            ? undefined
            : createPersonaClientDriver({
                choose: approvalChoice,
                turnSignal: () => controller.signal,
              });
        const requireToolApproval = mode !== "off";
        const policy = createPersonaWidgetToolCallPolicy({
          manager: {
            listTools: async () => ({
              tools: [{ name: "effectful", inputSchema }],
            }),
          },
          selectedServerIds: ["srv-a"],
          ...(driver ? { driver } : {}),
          requireToolApproval,
          turnSignal: () => controller.signal,
        });
        const actionBoundary = vi.fn(
          (serverId: string, toolName: string, args: Record<string, unknown>) =>
            policy(serverId, toolName, args, dispatch),
        );
        const browser = new McpAppBrowserHarness({
          enableViewTools: true,
          callTool: actionBoundary,
          readResource: async () => ({ contents: [] }),
          budgets: {
            renderTimeoutMs: 3000,
            settleTimeoutMs: 3000,
            paintTimeoutMs: 3000,
          },
        });
        const calls: ScriptedCall[] = [
          { name: "open_app", input: () => ({}) },
          {
            name: "computer",
            input: () => ({ action: "left_click", coordinate: [1000, 400] }),
          },
        ];
        const submissions: ScriptedSubmission[] = [];
        fixtureState.harness = createScriptedHarness(
          calls,
          submissions,
          () => {},
        );
        fixtureState.sandbox = sandboxProvider;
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
          ...buildComputerUseTools({
            harness: browser,
            getActiveToolCallId: () => "open-mounted-app",
            viewport: DEFAULT_VIEWPORT,
            wireFormat: true,
          }),
        } satisfies ToolSet;
        const engineErrors: unknown[] = [];

        try {
          const result = await runHarnessTurn(
            options({
              tools,
              builtInTools,
              requireToolApproval,
              abortSignal: controller.signal,
              onEngineError: (error: unknown) => engineErrors.push(error),
            }),
            "none",
          );

          expect(result.aborted).toBe(false);
          expect(result.messageHistory.length).toBeGreaterThan(0);
          expect(engineErrors).toEqual([]);
          expect(submissions).toHaveLength(2);
          expect(submissions[1]?.output).toBeDefined();
          expect(actionBoundary).toHaveBeenCalledTimes(1);
          expect(actionBoundary).toHaveBeenCalledWith("srv-a", "effectful", {
            value: 1,
          }, expect.any(Function), "open-mounted-app");
          expect(dispatch).toHaveBeenCalledTimes(mode === "off" ? 1 : 0);
          if (mode === "off") {
            expect(approvalChoice).not.toHaveBeenCalled();
          } else if (mode === "unavailable") {
            expect(approvalChoice).not.toHaveBeenCalled();
            expect(driver).toBeUndefined();
          } else {
            expect(approvalChoice).toHaveBeenCalledTimes(1);
            expect(approvalChoice).toHaveBeenCalledWith(
              { kind: "approval", tool: "effectful", arguments: { value: 1 } },
              expect.any(AbortSignal),
            );
            expect(driver?.takeReceipts()).toEqual([
              expect.objectContaining({
                kind: "approval",
                toolName: "effectful",
                serverId: "srv-a",
                outcome: mode === "denied" ? "denied" : "invalid",
              }),
            ]);
          }
        } finally {
          controller.abort();
          await browser.dispose();
        }
      }
    },
    120_000,
  );
});

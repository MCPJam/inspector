import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBridge } from "@ai-sdk/harness/bridge";
import { HarnessAgent, type HarnessAgentSession } from "@ai-sdk/harness/agent";
import type {
  HarnessV1NetworkSandboxSession,
  HarnessV1ResumeSessionState,
} from "@ai-sdk/harness";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { sanitizeForConvexTransport } from "@/shared/convex-sanitize";
import { MrtrSuspendedSignal } from "../../../mrtr-hosted-collector.js";
import {
  beginApiFormSuspension,
  commitApiFormSuspension,
  withApiTurnMrtrSuspension,
} from "../../api-turn-mrtr-suspension.js";
import { stampOrgCredentialRevision } from "../../org-credential-continuity.js";
import { callHostTool } from "../bridge/host-tool-call.js";
import { createCodexAppServer } from "../codex-appserver-harness.js";

const usage = {
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};
const finishReason = { unified: "stop", raw: undefined };

function createSandbox(port: number): HarnessV1NetworkSandboxSession {
  const sandbox: HarnessV1NetworkSandboxSession = {
    id: "sandbox",
    defaultWorkingDirectory: "/work",
    description: "fixture",
    ports: [port],
    readFile: async () => null,
    readBinaryFile: async () => null,
    readTextFile: async () => null,
    writeFile: async () => {},
    writeBinaryFile: async () => {},
    writeTextFile: async () => {},
    run: async () => ({ exitCode: 0, stdout: "/home/agent", stderr: "" }),
    spawn: async () => {
      throw new Error("The retained bridge is started by the test fixture");
    },
    getPortEndpoint: async ({ port: boundPort }) => ({
      url: `ws://127.0.0.1:${boundPort}`,
    }),
    getPortUrl: async ({ port: boundPort }) => `http://127.0.0.1:${boundPort}`,
    stop: async () => {},
    destroy: async () => {},
    restricted: () => sandbox,
  };
  return sandbox;
}

async function collect(stream: AsyncIterable<{ type: string }>) {
  const parts: Array<{ type: string }> = [];
  for await (const part of stream) parts.push(part);
  return parts;
}

describe("Codex retained host-tool result continuation", () => {
  it.each([
    {
      name: "empty arguments",
      args: {},
      changedArgs: { selection: { rank: 1, choices: [] } },
      expectedDigest: "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a",
    },
    {
      name: "nested arguments",
      args: {
        selection: { rank: 0, choices: [{ selected: true, label: "café" }, null] },
      },
      changedArgs: {
        selection: { rank: 1, choices: [{ selected: true, label: "café" }, null] },
      },
      expectedDigest: "f9b7baa1a6404bfe2b46fa6ff092214bdbfc4e5e2a7dc57a137400f2b8040d93",
    },
  ])("delivers the final result after approval and form suspensions with $name", async ({ args, changedArgs, expectedDigest }) => {
    const bridgeStateDir = await mkdtemp(join(tmpdir(), "codex-form-resume-"));
    const token = "retained-bridge-test-token";
    let bridge: Awaited<ReturnType<typeof runBridge>> | undefined;
    let originalResult: Promise<unknown> | undefined;
    let bridgeOperations = 0;
    let firstSession: HarnessAgentSession | undefined;
    let finishSuspension: ReturnType<typeof beginApiFormSuspension> | undefined;
    const inputSchema = z.object({
      selection: z.object({
        rank: z.number(),
        choices: z.array(z.object({ selected: z.boolean(), label: z.string() }).nullable()),
      }).optional(),
    });
    const operation = {
      continuationId: "continuation",
      operationId: "operation",
      serverId: "server",
    };
    const initialExecute = vi.fn(async () => {
      throw new MrtrSuspendedSignal(operation.continuationId, 1, operation.operationId);
    });
    const wrapped = withApiTurnMrtrSuspension({
      tool: { execute: initialExecute },
      toolName: "server__echo",
      onSuspend: ({ execution }) => {
        const session = firstSession;
        if (!session) throw new Error("Initial harness session is missing");
        finishSuspension = beginApiFormSuspension({
          operation,
          pause: {
            ...operation,
            turnId: "turn",
            executionOwnerToken: "owner",
            hostId: "host",
            hostConfigId: "config",
            resumeRequestJson: "{}",
            toolCallId: execution.toolCallId,
            toolName: execution.toolName,
            toolInputDigest: execution.inputDigest,
            pendingInputRequests: [],
          },
        }, () => session.suspendTurn());
      },
    });
    if (!wrapped || typeof wrapped !== "object" || !("execute" in wrapped) ||
        typeof wrapped.execute !== "function") {
      throw new Error("Expected the form suspension tool wrapper");
    }
    const execute = wrapped.execute;

    try {
      bridge = await runBridge({
        bridgeType: "codex",
        bridgeStateDir,
        token,
        port: 0,
        onExit: () => {},
        onStart: async (_start, turn) => {
          bridgeOperations++;
          originalResult = callHostTool(
            { turn, aliasToCanonical: new Map() },
            { toolName: "server__echo", input: args },
          );
          await originalResult;
          turn.emit({ type: "finish-step", finishReason, usage });
          turn.emit({ type: "finish", finishReason, totalUsage: usage });
        },
      });

      const { port } = bridge;
      const harness = createCodexAppServer();
      const sandbox = createSandbox(port);
      const resumeState: HarnessV1ResumeSessionState = {
        type: "resume-session",
        harnessId: "codex",
        specificationVersion: "harness-v1",
        data: {
          bridge: { port, token, lastSeenEventId: 0 },
        },
      };
      const firstAgent = new HarnessAgent({
        harness,
        permissionMode: "allow-reads",
        toolApproval: { server__echo: "user-approval" },
        tools: {
          server__echo: {
            inputSchema,
            execute: (input, options) => execute(input, options),
          },
        },
      });
      firstSession = await firstAgent.createSession({
        sessionId: "session",
        sandboxSession: sandbox,
        resumeFrom: resumeState,
      });
      const first = await firstAgent.stream({ session: firstSession, prompt: "echo" });
      await collect(first.fullStream);
      expect(initialExecute).not.toHaveBeenCalled();
      const approvalState = await firstSession.suspendTurn();
      const [approval] = approvalState.pendingToolApprovals ?? [];
      if (!approval) throw new Error("The host tool did not request approval");
      firstSession = await firstAgent.createSession({
        sessionId: "session",
        sandboxSession: sandbox,
        continueFrom: approvalState,
      });
      const approved = await firstAgent.continueStream({
        session: firstSession,
        toolApprovalContinuations: [{ approvalId: approval.approvalId, approved: true }],
      });
      await collect(approved.fullStream);
      if (!finishSuspension) throw new Error("The host tool did not suspend the turn");
      const form = await finishSuspension();
      const { continueState: pauseState, pause } = form;
      expect(pause.toolInputDigest).toBe(expectedDigest);
      const fetchCommit = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }));
      vi.stubEnv("CONVEX_HTTP_URL", "https://checkpoint.invalid");
      vi.stubGlobal("fetch", fetchCommit);
      try {
        expect(await commitApiFormSuspension(form, {
          owner: { ownerType: "direct-chat", projectId: "project", harnessId: "codex", chatSessionId: "chat" },
          leaseId: "lease",
          expectedStateVersion: 1,
          harnessSessionId: "session",
          computerId: "computer",
          runtimeFingerprint: "fingerprint",
          bearer: "synthetic",
        }, (state) => sanitizeForConvexTransport(stampOrgCredentialRevision(state, "revision")))).toBe(true);
      } finally {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
      }
      const body = fetchCommit.mock.calls[0]?.[1]?.body;
      if (typeof body !== "string") throw new Error("Expected a serialized commit body");
      const wire = z.object({
        apiInputPause: z.object({
          continuationId: z.string(),
          operationId: z.string(),
          serverId: z.string(),
          toolCallId: z.string(),
          toolName: z.string(),
          toolInputDigest: z.string(),
        }),
        resumeState: z.object({
          mcpjamOrgCredentialRevision: z.string(),
          resumeState: z.object({
            pendingToolResults: z.array(z.object({
              toolCallId: z.string(),
              toolName: z.string(),
              input: z.string(),
            }).passthrough()),
          }).passthrough(),
        }),
      }).parse(JSON.parse(body));
      expect(wire.apiInputPause).toEqual(expect.objectContaining({ toolInputDigest: expectedDigest }));
      const backend = process.env.MCPJAM_FORM_CONTRACT_BACKEND;
      if (backend) {
        const { pendingToolResultMatches } = await vi.importActual<{
          pendingToolResultMatches: (state: unknown, binding: typeof wire.apiInputPause) => boolean;
        }>(join(backend, "convex/lib/chatSessionTurnLease.ts"));
        const binding = wire.apiInputPause;
        const state = wire.resumeState.resumeState;
        const withInput = (input: unknown) => ({
          ...state,
          pendingToolResults: state.pendingToolResults.map((item) => ({ ...item, input })),
        });
        expect(pendingToolResultMatches(wire.resumeState, binding)).toBe(true);
        expect(pendingToolResultMatches(state, binding)).toBe(true);
        expect(pendingToolResultMatches(withInput(args), binding)).toBe(true);
        expect(pendingToolResultMatches(withInput(changedArgs), binding)).toBe(false);
        expect(pendingToolResultMatches(state, { ...binding, toolCallId: "other" })).toBe(false);
        expect(pendingToolResultMatches(state, { ...binding, toolName: "other" })).toBe(false);
        expect(pendingToolResultMatches(state, { ...binding, operationId: "other" })).toBe(false);
        expect(pendingToolResultMatches(state, { ...binding, continuationId: "other" })).toBe(false);
        expect(pendingToolResultMatches(state, { ...binding, serverId: "other" })).toBe(false);
      }

      const savedState = JSON.parse(JSON.stringify(pauseState));
      const pending = savedState.pendingToolResults?.[0];
      expect(pending?.toolName).toBe("server__echo");
      expect(pending?.toolCallId).toBe(pause.toolCallId);
      expect(initialExecute).toHaveBeenCalledTimes(1);
      expect(bridgeOperations).toBe(1);
      expect(originalResult).toBeDefined();

      const replacementExecute = vi.fn(async () => {
        throw new Error("A resumed tool result must not re-execute the host call");
      });
      const replacementAgent = new HarnessAgent({
        harness,
        permissionMode: "allow-reads",
        tools: {
          server__echo: {
            inputSchema,
            execute: replacementExecute,
          },
        },
      });
      const replacement = await replacementAgent.createSession({
        sessionId: "session",
        sandboxSession: sandbox,
        continueFrom: savedState,
      });
      const finalResult = {
        content: [{ type: "text", text: "original operation complete" }],
      };
      const continued = await replacementAgent.continueStream({
        session: replacement,
        toolResultContinuations: [
          {
            type: "tool-result",
            toolCallId: pending.toolCallId,
            toolName: "server__echo",
            input: args,
            output: { type: "json", value: finalResult },
          },
        ],
      });
      await collect(continued.fullStream);

      expect(await originalResult).toEqual(finalResult);
      expect(replacementExecute).not.toHaveBeenCalled();
      expect(bridgeOperations).toBe(1);
      await replacement.destroy();
    } finally {
      await bridge?.close();
      await rm(bridgeStateDir, { recursive: true, force: true });
    }
  }, 10000);
});

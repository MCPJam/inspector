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
import { MrtrSuspendedSignal } from "../../../mrtr-hosted-collector.js";
import {
  beginApiFormSuspension,
  withApiTurnMrtrSuspension,
} from "../../api-turn-mrtr-suspension.js";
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
  it("delivers the final result after approval and form suspensions", async () => {
    const bridgeStateDir = await mkdtemp(join(tmpdir(), "codex-form-resume-"));
    const token = "retained-bridge-test-token";
    let bridge: Awaited<ReturnType<typeof runBridge>> | undefined;
    let originalResult: Promise<unknown> | undefined;
    let bridgeOperations = 0;
    let firstSession: HarnessAgentSession | undefined;
    let finishSuspension: ReturnType<typeof beginApiFormSuspension> | undefined;
    const inputSchema = z.object({ value: z.string() });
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
            { toolName: "server__echo", input: { value: "request" } },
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
      const { continueState: pauseState, pause } = await finishSuspension();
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
            inputSchema: z.object({ value: z.string() }),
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
            input: { value: "request" },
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

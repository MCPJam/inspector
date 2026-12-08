import { mkdir, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { runBridge, type BridgeTurn } from "@ai-sdk/harness/bridge";
import type { LanguageModelV4FinishReason } from "@ai-sdk/provider";
import { CopilotClient, RuntimeConnection } from "@github/copilot-sdk";
import { buildHostToolCatalog } from "../../codex-appserver/bridge/host-tool-catalog.js";
import { callHostTool } from "../../codex-appserver/bridge/host-tool-call.js";
import {
  createNativeMcpCalls,
  nativeMcpSessionConfig,
  parseNativeMcpServers,
  stampNativeMcpCall,
} from "./native-mcp.js";
import { sessionSkillsAndTools } from "./session-skills.js";
import { createCopilotStepUsage } from "./step-usage.js";
import { APP_HANDOFF_YIELD_TIMEOUT_MS, createNativeAppHandoff } from "../../shared/app-handoff.js";
import { toCopilotHostToolResult } from "./tool-result.js";

const { values } = parseArgs({
  options: {
    workdir: { type: "string" },
    "bridge-state-dir": { type: "string" },
    "session-data-dir": { type: "string" },
    "bootstrap-dir": { type: "string" },
    // On the member's computer the bootstrap is split along its two trusted
    // sources: the verified vendor pack and the Inspector layer.
    "vendor-dir": { type: "string" },
    "layer-dir": { type: "string" },
  },
});
const workdir = values.workdir;
const sessionDataDir = values["session-data-dir"];
const bridgeStateDir = values["bridge-state-dir"];
const vendorDir = values["vendor-dir"] ?? values["bootstrap-dir"];
if (!workdir || !sessionDataDir || !bridgeStateDir || !vendorDir)
  throw new Error("Missing Copilot bridge directories.");
const baseUrl = process.env.OPENAI_BASE_URL;
const apiKey = process.env.COPILOT_MODEL_PROXY_PLACEHOLDER;
if (!baseUrl || !apiKey)
  throw new Error("Missing Copilot model proxy configuration.");
const home = join(sessionDataDir, "copilot-home");
await mkdir(home, { recursive: true });

/** The platform build `npm-loader.js` itself would run on this machine. */
async function copilotCliPath(vendor: string): Promise<string> {
  const loader = createRequire(
    await realpath(join(vendor, "node_modules/@github/copilot/npm-loader.js")),
  );
  const builds = process.platform === "linux" ? ["linux", "linuxmusl"] : [process.platform];
  for (const build of builds) {
    try {
      return loader.resolve(`@github/copilot-${build}-${process.arch}`);
    } catch {
      // Not installed for this build; the next candidate may be.
    }
  }
  throw new Error(`No GitHub Copilot CLI build for ${process.platform}-${process.arch}.`);
}

const client = new CopilotClient({
  workingDirectory: workdir,
  baseDirectory: home,
  useLoggedInUser: false,
  mode: "empty",
  connection: RuntimeConnection.forStdio({
    path: await copilotCliPath(vendorDir),
    args: ["--disable-builtin-mcps"],
    env: {
      HOME: home,
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      // Windows reads the profile from these, not HOME.
      ...(process.platform === "win32"
        ? {
            USERPROFILE: home,
            APPDATA: join(home, "AppData", "Roaming"),
            LOCALAPPDATA: join(home, "AppData", "Local"),
            ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
            ...(process.env.TEMP ? { TEMP: process.env.TEMP, TMP: process.env.TEMP } : {}),
          }
        : {}),
    },
  }),
});

/**
 * The host's answer to one approval request. A Stop, or a host that went away
 * mid-decision, answers no: nothing unapproved may run.
 */
function askHost(
  turn: BridgeTurn,
  approvalId: string,
): Promise<{ approved: boolean; reason?: string }> {
  return new Promise((resolve) => {
    const stop = () => resolve({ approved: false });
    if (turn.abortSignal.aborted) return stop();
    turn.abortSignal.addEventListener("abort", stop, { once: true });
    turn
      .requestToolApproval(approvalId)
      .then(
        resolve,
        (error: unknown) => {
          turn.bridgeLog({
            level: "warn",
            subsystem: "approval",
            message: "approval request failed; denying",
            error,
          });
          resolve({ approved: false });
        },
      )
      .finally(() => turn.abortSignal.removeEventListener("abort", stop));
  });
}

type Start = {
  type: "start";
  model: string;
  prompt: string;
  instructions?: string;
  tools?: Parameters<typeof buildHostToolCatalog>[0];
  resumeThreadId?: string;
  /** MCPJam proxy or forwarder endpoints the CLI's own MCP client dials. */
  nativeMcpServers?: unknown;
  /** Forwarded servers: stamp the forwarder's correlation id on each call. */
  correlateNativeMcp?: boolean;
  permissionMode?: string;
  caseApprovalTools?: Record<string, readonly string[]>;
};
let threadId: string | undefined;
await runBridge<Start>({
  bridgeType: "copilot-cli",
  bridgeStateDir,
  onStart: async (start, turn) => {
    await client.start();
    turn.abortSignal.throwIfAborted();
    const { descriptors, aliasToCanonical } = buildHostToolCatalog(
      start.tools ?? [],
    );
    const nativeServers = parseNativeMcpServers(start.nativeMcpServers);
    const handoff = createNativeAppHandoff(turn.abortSignal, () => yieldToApp());
    const { mcpServers, mcpToolPatterns } =
      nativeMcpSessionConfig(nativeServers);
    const hostToolNames = new Set(descriptors.map(({ name }) => name));
    const askAll = start.permissionMode !== "allow-all";
    const ask = askAll || start.caseApprovalTools;
    const stepUsage = createCopilotStepUsage();
    const nativeMcp = createNativeMcpCalls({
      servers: nativeServers,
      emit: (part) => {
        if (part.type === "finish-step") {
          // The host finalizes this segment before Copilot can finish its tool.
          const { usage } = stepUsage.takeStep({
            unified: "tool-calls",
            raw: "awaiting-approval",
          });
          turn.emit({ ...part, usage });
          stepUsage.checkpoint();
        } else {
          turn.emit(part);
        }
      },
      hostToolNames,
      ...(ask ? { ask: (approvalId: string) => askHost(turn, approvalId) } : {}),
      ...(!askAll && start.caseApprovalTools ? { approvalTools: start.caseApprovalTools } : {}),
    });
    const tools = descriptors.map(({ name, description, inputSchema }) => ({
      name,
      description,
      parameters: inputSchema,
      defer: "never" as const,
      // The host's needsApproval gate owns dispatch. MCP calls ask through
      // `nativeMcp.permission`; every other CLI request is denied.
      skipPermission: true,
      handler: async (input: unknown, invocation: { toolCallId: string }) => {
        turn.abortSignal.throwIfAborted();
        const result = await handoff.runTool(
          aliasToCanonical.get(name) ?? name,
          invocation.toolCallId,
          (unwrap) => callHostTool(
            { turn, aliasToCanonical },
            { toolName: name, input },
            unwrap,
          ),
        );
        return toCopilotHostToolResult(result);
      },
    }));
    const config = {
      workingDirectory: workdir,
      streaming: true,
      model: start.model,
      tools,
      // This process keeps the box's home; the runtime's is `copilot-home`.
      ...sessionSkillsAndTools(
        homedir(),
        tools.map(({ name }) => name),
        mcpToolPatterns,
      ),
      ...(mcpServers ? { mcpServers } : {}),
      ...(mcpServers &&
      (ask || start.correlateNativeMcp)
        ? {
            hooks: {
              ...(ask
                ? { onPreToolUse: nativeMcp.preToolUse }
                : {}),
              ...(start.correlateNativeMcp
                ? { onPreMcpToolCall: stampNativeMcpCall }
                : {}),
            },
          }
        : {}),
      ...(start.instructions
        ? {
            systemMessage: {
              mode: "append" as const,
              content: start.instructions,
            },
          }
        : {}),
      provider: {
        type: "openai" as const,
        wireApi: "responses" as const,
        transport: "http" as const,
        baseUrl,
        apiKey,
      },
      onPermissionRequest: (
        request: Parameters<typeof nativeMcp.permission>[0],
      ) => nativeMcp.permission(request, () => handoff.pending),
    };
    const resume = threadId ?? start.resumeThreadId;
    const session = resume
      ? await client.resumeSession(resume, config)
      : await client.createSession(config);
    threadId = session.sessionId;
    turn.emit({ type: "bridge-thread", threadId });
    turn.emit({ type: "stream-start", modelId: start.model });
    const openText = new Set<string>();
    const streamedText = new Set<string>();
    let stepOpen = true;
    const closeText = (id: string) => {
      if (openText.delete(id)) turn.emit({ type: "text-end", id });
    };
    const finishStep = (fallback: LanguageModelV4FinishReason) => {
      for (const id of openText) closeText(id);
      if (!stepOpen) return;
      turn.emit({ type: "finish-step", ...stepUsage.takeStep(fallback) });
      stepOpen = false;
    };
    // A retained turn can wait for a human longer than the SDK sendAndWait timeout.
    let finishTurn!: () => void;
    let failTurn!: (error: Error) => void;
    const completed = new Promise<void>((resolve, reject) => {
      finishTurn = resolve;
      failTurn = reject;
    });
    let yieldedToApp = false;
    let yieldTimeout: ReturnType<typeof setTimeout> | undefined;
    const yieldToApp = () => {
      // The SDK's abort keeps this session valid for the next user message.
      yieldedToApp = true;
      turn.bridgeLog({
        level: "info",
        subsystem: "apps",
        message: "Ending the active Copilot prompt for a queued App message.",
      });
      yieldTimeout = setTimeout(
        () => failTurn(new Error("Copilot did not finish the App handoff interrupt")),
        APP_HANDOFF_YIELD_TIMEOUT_MS,
      );
      void session.abort().then(finishTurn, failTurn);
    };
    const unlisten = session.on((event) => {
      if (turn.abortSignal.aborted) return;
      const translated = nativeMcp.translate(event);
      if (event.type === "tool.execution_start") {
        handoff.nativeToolStarted(event.data.toolCallId);
      } else if (event.type === "tool.execution_complete") {
        handoff.nativeToolCompleted(event.data.toolCallId);
      }
      if (translated) return;
      if (event.type === "assistant.message_delta" && event.data.deltaContent) {
        const id = event.data.messageId;
        if (!openText.has(id)) {
          openText.add(id);
          streamedText.add(id);
          turn.emit({ type: "text-start", id });
        }
        turn.emit({ type: "text-delta", id, delta: event.data.deltaContent });
      } else if (event.type === "assistant.message") {
        const { messageId: id, content } = event.data;
        closeText(id);
        if (content && !streamedText.has(id)) {
          turn.emit({ type: "text-start", id });
          turn.emit({ type: "text-delta", id, delta: content });
          turn.emit({ type: "text-end", id });
        }
      } else if (event.type === "assistant.turn_start") {
        stepOpen = true;
      } else if (event.type === "assistant.turn_end") {
        // Usage arrives before the assistant message and tool executions.
        finishStep({ unified: "stop", raw: undefined });
      } else if (event.type === "session.idle" && !yieldedToApp) {
        handoff.close();
        finishTurn();
      } else if (event.type === "session.error") {
        failTurn(new Error(event.data.message));
      } else if (event.type === "assistant.usage") {
        stepOpen = true;
        stepUsage.record(event.data);
      }
    });
    const abort = () => {
      if (!yieldedToApp) void session.abort().then(finishTurn, failTurn);
    };
    turn.abortSignal.addEventListener("abort", abort, { once: true });
    try {
      turn.abortSignal.throwIfAborted();
      await Promise.all([completed, session.send(start.prompt)]);
      if (yieldedToApp) nativeMcp.finishInterrupted();
      const finishReason: LanguageModelV4FinishReason = {
        unified: turn.abortSignal.aborted ? "other" : "stop",
        raw: turn.abortSignal.aborted
          ? "aborted"
          : yieldedToApp
            ? "app-handoff"
            : "idle",
      };
      finishStep(finishReason);
      turn.emit({ type: "finish", finishReason, totalUsage: stepUsage.total() });
    } finally {
      clearTimeout(yieldTimeout);
      handoff.close();
      unlisten();
      turn.abortSignal.removeEventListener("abort", abort);
      await session.disconnect();
    }
  },
  onStop: async () => {
    await client.stop();
    return { threadId };
  },
  onDestroy: async () => {
    await client.stop();
  },
});

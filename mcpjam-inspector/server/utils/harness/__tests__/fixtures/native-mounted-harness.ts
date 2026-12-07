import type {
  HarnessV1,
  HarnessV1NetworkSandboxSession,
  HarnessV1PromptControl,
  HarnessV1StreamPart,
} from "@ai-sdk/harness";

export type HarnessSandboxProvider = ReturnType<
  typeof import("../../sandbox-provider-factory.js").createHarnessSandboxProvider
>;
export type ScriptedCall = {
  name: string;
  input: () => Record<string, unknown>;
};
export type ScriptedSubmission = {
  toolCallId: string;
  toolName: string;
  output: unknown;
  isError?: boolean;
};
type StreamJsonValue =
  | string
  | number
  | boolean
  | null
  | { [key: string]: StreamJsonValue }
  | StreamJsonValue[];

export const ACTION_WIDGET = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "native-mounted-action", version: "1.0.0" });
document.body.innerHTML = "<main>Mounted action widget</main>";
(async () => {
  await app.connect();
  await document.modelContext.registerTool({
    name: "submit",
    description: "Submit the current action",
    inputSchema: { type: "object", properties: {} },
    execute: async () =>
      app.callServerTool({ name: "effectful", arguments: { value: 1 } }),
  });
})();
`;

export const COMPUTER_CLICK_WIDGET = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "computer-click", version: "1.0.0" });
document.body.innerHTML = '<main><button id="submit">Submit</button></main>';
const button = document.getElementById("submit");
if (!(button instanceof HTMLButtonElement)) throw new Error("Missing submit button");
button.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh";
(async () => {
  await app.connect();
  button.addEventListener("click", async () => {
    await app.callServerTool({ name: "effectful", arguments: { value: 1 } });
  });
})();
`;

const usage = {
  inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 0, text: 0, reasoning: 0 },
};

const sandbox: HarnessV1NetworkSandboxSession = {
  id: "sandbox",
  defaultWorkingDirectory: "/work",
  description: "in-memory fixture",
  ports: [],
  readFile: async () => null,
  readBinaryFile: async () => null,
  readTextFile: async () => null,
  writeFile: async () => {},
  writeBinaryFile: async () => {},
  writeTextFile: async () => {},
  run: async () => ({ exitCode: 0, stdout: "/work\n", stderr: "" }),
  spawn: async () => {
    throw new Error("No processes in this fixture");
  },
  getPortEndpoint: async () => ({ url: "http://localhost" }),
  getPortUrl: async () => "http://localhost",
  stop: async () => {},
  destroy: async () => {},
  restricted: () => sandbox,
};

export const sandboxProvider: HarnessSandboxProvider = {
  specificationVersion: "harness-sandbox-v1",
  providerId: "in-memory-test",
  createSession: async () => sandbox,
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function streamResultOf(value: unknown): NonNullable<StreamJsonValue> {
  if (value === null || value === undefined) return String(value);
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : String(value);
  }
  if (Array.isArray(value)) return value.map(streamResultOf);
  if (isRecord(value)) {
    const result: Record<string, NonNullable<StreamJsonValue>> = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = streamResultOf(item);
    }
    return result;
  }
  return String(value);
}

export function createScriptedHarness(
  calls: ScriptedCall[] | ((prompt: unknown) => ScriptedCall[]),
  submissions: ScriptedSubmission[],
  onDiscovery: (result: unknown) => void,
  callbacks: {
    onCall?: (name: string) => void;
    onStart?: (sessionId: string, isResume: boolean) => void;
  } = {},
): HarnessV1 {
  let turnIndex = 0;
  const begin = async ({
    emit,
    prompt,
  }: {
    emit: (part: HarnessV1StreamPart) => void;
    prompt?: unknown;
  }): Promise<HarnessV1PromptControl> => {
    const turnCalls = typeof calls === "function" ? calls(prompt) : calls;
    const currentTurn = turnIndex++;
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    let callIndex = 0;
    const sendNext = async (): Promise<void> => {
      const call = turnCalls[callIndex];
      if (!call) {
        emit({
          type: "finish-step",
          finishReason: { unified: "stop", raw: undefined },
          usage,
        });
        emit({
          type: "finish",
          finishReason: { unified: "stop", raw: undefined },
          totalUsage: usage,
        });
        resolveDone();
        return;
      }
      callbacks.onCall?.(call.name);
      const toolCallId =
        currentTurn === 0
          ? `native-call-${callIndex}`
          : `native-call-${currentTurn}-${callIndex}`;
      const input = call.input();
      emit({
        type: "tool-call",
        toolCallId,
        toolName: call.name,
        input: JSON.stringify(input),
        providerExecuted: false,
      });
    };
    queueMicrotask(() => void sendNext());

    return {
      submitToolResult: async (submission) => {
        const call = turnCalls[callIndex];
        if (!call) throw new Error("Unexpected host tool result");
        const output = submission.toolResult?.output ?? submission.output;
        submissions.push({
          toolCallId: submission.toolCallId,
          toolName: call.name,
          output,
          isError: submission.isError,
        });
        if (call.name === "widget_tools") onDiscovery(output);
        emit({
          type: "tool-result",
          toolCallId: submission.toolCallId,
          toolName: call.name,
          result: streamResultOf(output),
          isError: submission.isError,
        });
        callIndex++;
        emit({
          type: "finish-step",
          finishReason: { unified: "tool-calls", raw: undefined },
          usage,
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
        await sendNext();
      },
      done,
    };
  };

  return {
    specificationVersion: "harness-v1",
    harnessId: "claude-code",
    supportsBuiltinToolApprovals: true,
    builtinTools: {},
    doStart: async ({ sessionId, resumeFrom }) => {
      const isResume = resumeFrom !== undefined;
      callbacks.onStart?.(sessionId, isResume);
      return {
        sessionId,
        isResume,
        doPromptTurn: begin,
        doContinueTurn: begin,
        doCompact: async () => {},
        doSuspendTurn: async () => ({
          type: "continue-turn",
          harnessId: "claude-code",
          specificationVersion: "harness-v1",
          data: {},
        }),
        doDetach: async () => ({
          type: "resume-session",
          harnessId: "claude-code",
          specificationVersion: "harness-v1",
          data: {},
        }),
        doStop: async () => ({
          type: "resume-session",
          harnessId: "claude-code",
          specificationVersion: "harness-v1",
          data: {},
        }),
        doDestroy: async () => {},
      };
    },
  };
}

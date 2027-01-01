import { MCPClientManager } from "@mcpjam/sdk";
import type { ToolPolicySnapshot } from "@mcpjam/sdk/contract";
import type { ModelMessage } from "@ai-sdk/provider-utils";
import type { runHarnessTurn } from "../../run-harness-turn.js";

type RunHarnessTurnOptions = Parameters<typeof runHarnessTurn>[0];

const snapshot: ToolPolicySnapshot = {
  mode: "default",
  denied: {
    delete_repo: { reason: "denyList", classification: "destructive" },
  },
  known: ["delete_repo", "read_file", "effectful"],
  unknownTool: "deny",
};

export function nativeMountedOptions(
  overrides: Partial<RunHarnessTurnOptions> = {},
): RunHarnessTurnOptions {
  const { tools = {}, mcpClientManager, ...rest } = overrides;
  const messages: ModelMessage[] = [
    { role: "user", content: "Use the mounted app" },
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

import type { HarnessV1 } from "@ai-sdk/harness";
import { createRetainedBridgeHarness } from "../codex-appserver/codex-appserver-harness.js";
import type { HarnessMcpJson } from "../mcp-config.js";
import { bootstrapFiles } from "./generated/bootstrap.js";
import { COPILOT_BOOTSTRAP_COMMANDS, COPILOT_BOOTSTRAP_DIR } from "./bootstrap-recipe.js";
import { patchCopilotRelayResume } from "./relay-resume.js";

const harnessId = "copilot-cli";
const bootstrapDir = COPILOT_BOOTSTRAP_DIR;

export function createCopilotCli(settings: {
  model: string;
  startupTimeoutMs?: number;
  auth: Readonly<Record<string, string>>;
  /** MCPJam proxy or forwarder endpoints the CLI's own MCP client dials. */
  nativeMcpServers?: HarnessMcpJson["mcpServers"];
  /** Proxy receipts or forwarded results need the runtime's tool call id. */
  correlateNativeMcp?: boolean;
  caseApprovalTools?: Record<string, readonly string[]>;
}) {
  return createRetainedBridgeHarness(settings, {
    id: harnessId,
    builtinTools: {},
    requiresLiveContinuation: true,
    bootstrapDir,
    getBootstrap: async () => ({
      harnessId,
      bootstrapDir,
      files: Object.entries(bootstrapFiles).map(([name, content]) => ({
        path: `${bootstrapDir}/${name}`,
        content: name === "bridge.mjs" ? patchCopilotRelayResume(content) : content,
      })),
      commands: COPILOT_BOOTSTRAP_COMMANDS.map((command) => ({ command })),
    }),
  });
}

/**
 * A live Copilot session keeps the MCP headers it started with (measured on
 * 1.0.92: restarting a server with a new config reuses the old headers), so a
 * paused turn cannot take credentials its continuation mints: a forwarded
 * turn's grant, or a proxy token bound to the paused turn's lease. A chat
 * lane's session envelopes stay valid and relay-backed proxies rotate behind
 * a stable loopback URL. Other paused turns cannot safely be continued.
 */
export function refuseForwardedContinuation<T extends HarnessV1>(
  runtime: T,
): T {
  return new Proxy(runtime, {
    get(target, key) {
      if (key === "doStart")
        return async (options: Parameters<T["doStart"]>[0]) => {
          if (options.continueFrom)
            throw new Error(
              "GitHub Copilot CLI cannot continue this turn after a pause. Send your message again to start a new turn.",
            );
          return target.doStart(options);
        };
      const value = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

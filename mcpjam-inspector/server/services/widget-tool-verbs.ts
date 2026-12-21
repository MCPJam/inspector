import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { McpAppBrowserHarness } from "../utils/mcp-app-browser-harness.js";
import { NATIVE_APP_HANDOFF } from "../utils/harness/shared/app-handoff.js";

export const WIDGET_TOOL_VERBS = ["widget_tools", "widget_call_tool"];

/**
 * Fixed verbs let every engine discover a view rendered during its turn. No
 * client offers them, so they belong to the run, which records them as
 * run-only (`shared/client-presentation/model-tools.ts`).
 */
export function buildWidgetToolVerbs(
  harness: () => McpAppBrowserHarness,
  trackAppFollowUps?: boolean,
): ToolSet {
  return {
    widget_tools: Object.assign(
      tool({
        description:
          "List the tools exposed by the currently displayed MCP App. Use its viewId when calling a tool.",
        inputSchema: z.object({}),
        execute: async (_input, { abortSignal }) =>
          (await harness().viewTools.list(abortSignal)) ?? {
            viewId: null,
            tools: [],
          },
      }),
      { _toolOrigin: "builtin", _toolOwner: "run", needsApproval: false },
    ),
    widget_call_tool: Object.assign(
      tool({
        description:
          "Call a tool in the displayed MCP App using the viewId and tool name returned by widget_tools.",
        inputSchema: z.object({
          viewId: z.string(),
          name: z.string(),
          arguments: z.record(z.string(), z.unknown()).default({}),
        }),
        execute: async (input, { abortSignal }) => {
          let queued = false;
          const result = await harness().viewTools
            .call(
              input.viewId,
              input.name,
              input.arguments,
              abortSignal,
              trackAppFollowUps ? () => { queued = true; } : undefined,
            )
            .catch((error: unknown) => {
              if (!queued || abortSignal?.aborted) throw error;
              // Report the error through the tool result so the native bridge
              // also receives the receipt for the message already admitted.
              return {
                isError: true,
                content: [{
                  type: "text",
                  text: error instanceof Error ? error.message : String(error),
                }],
              };
            });
          if (!trackAppFollowUps) return result;
          // Wrap the App-owned result so its own fields cannot signal a yield.
          return {
            [NATIVE_APP_HANDOFF]: {
              result,
              queued,
            },
          };
        },
      }),
      { _toolOrigin: "builtin", _toolOwner: "run", needsApproval: false },
    ),
  };
}

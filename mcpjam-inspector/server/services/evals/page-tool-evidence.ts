/**
 * What a check sees of a run on a web page (EFTW-128).
 *
 * Authors write a page tool's name as the site gives it, never MCPJam's
 * model-facing `webmcp_<name>`, which is sanitized and can carry a collision
 * suffix. The model reaches a page tool one of two ways, and both arrive here
 * under the site's name: a first-class call through the name map its browser
 * tools minted, and the generic `browser_webmcp_invoke` verb through the name
 * and input it carried.
 *
 * Looking at the page is not acting on it, so a look-only browser call does not
 * count against strict checks (extra-call caps, negative tests, "only these
 * tools") unless the case names that tool itself.
 *
 * The trace keeps exactly what the model called; only grading reads this, as
 * with App view tools (`view-tool-evidence.ts`).
 */
import { BROWSER_OBSERVATION_TOOL_NAMES } from "@/shared/client-fulfilled-tools";
import type { ToolCall } from "../../../shared/eval-matching.js";

const INVOKE_VERB = "browser_webmcp_invoke";

/** The page tool a generic invoke named, or null for a malformed call. */
function invokedPageTool(
  args: Record<string, unknown> | undefined,
): { toolName: string; input: Record<string, unknown> } | null {
  const toolName = args?.toolName;
  if (typeof toolName !== "string" || !toolName) return null;
  const input = args?.input;
  return {
    toolName,
    input:
      input && typeof input === "object" && !Array.isArray(input)
        ? (input as Record<string, unknown>)
        : {},
  };
}

export function pageToolEvidence(
  calls: readonly ToolCall[][],
  args: {
    /** Model-facing `webmcp_*` name to the name the site gives the tool. */
    pageToolNames: ReadonlyMap<string, string>;
    /** Tool names the case's checks name; a look-only call named here counts. */
    namedByChecks: ReadonlySet<string>;
  },
): ToolCall[][] {
  return calls.map((turn) =>
    turn.flatMap((call): ToolCall[] => {
      const siteName = args.pageToolNames.get(call.toolName);
      if (siteName) return [{ ...call, toolName: siteName }];
      if (call.toolName === INVOKE_VERB) {
        const invoked = invokedPageTool(call.arguments);
        return [
          invoked
            ? { ...call, toolName: invoked.toolName, arguments: invoked.input }
            : call,
        ];
      }
      if (
        BROWSER_OBSERVATION_TOOL_NAMES.has(call.toolName) &&
        !args.namedByChecks.has(call.toolName)
      ) {
        return [];
      }
      return [call];
    }),
  );
}

/** Every tool name a case's expected calls name, across its turns. */
export function toolNamesNamedByCase(test: {
  expectedToolCalls?: ReadonlyArray<{ toolName?: unknown }>;
  promptTurns?: ReadonlyArray<{
    expectedToolCalls?: ReadonlyArray<{ toolName?: unknown }>;
  }>;
}): Set<string> {
  const names = new Set<string>();
  const add = (calls?: ReadonlyArray<{ toolName?: unknown }>) => {
    for (const call of calls ?? []) {
      if (typeof call.toolName === "string") names.add(call.toolName);
    }
  };
  add(test.expectedToolCalls);
  for (const turn of test.promptTurns ?? []) add(turn.expectedToolCalls);
  return names;
}

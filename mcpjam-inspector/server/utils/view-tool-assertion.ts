/**
 * The `viewToolReturned` widget assertion: call a tool the App's view
 * publishes (what `widget_tools` lists and `widget_call_tool` calls) and
 * compare what it returned. Only a tool the App marks read-only is called,
 * since a check must not change the App. The call is the check's own, so it
 * is not one of the run's tool calls. What the App returns is data: it is
 * compared and shown, never acted on.
 */
import { isDeepStrictEqual } from "node:util";
import type { WidgetAssertion } from "@/shared/steps";
import { validateDeclaredArgs } from "../../shared/declared-tools.js";
import { logger } from "./logger.js";
import type { McpAppBrowserHarness } from "./mcp-app-browser-harness.js";
import type { McpAppViewTools } from "./mcp-app-view-tools.js";

type ViewToolReturned = Extract<WidgetAssertion, { kind: "viewToolReturned" }>;
type ViewToolResult = Awaited<ReturnType<McpAppViewTools["callForCheck"]>>;

/** How long the App's tool has to answer. */
export const VIEW_TOOL_CHECK_TIMEOUT_MS = 10_000;
/** How much of the App's answer, and of a value, a failed check shows. */
const SHOWN_ANSWER_CHARS = 500;
const SHOWN_VALUE_CHARS = 200;
const SHOWN_TOOL_NAMES = 10;

export type ViewToolCheckHarness = Pick<
  McpAppBrowserHarness,
  "getMountedWidgetId" | "showMountedApp" | "isWidgetMounted"
> & { viewTools: Pick<McpAppViewTools, "list" | "callForCheck"> };

export async function checkViewToolReturned(
  harness: ViewToolCheckHarness,
  viewId: string,
  assertion: ViewToolReturned,
  timeoutMs = VIEW_TOOL_CHECK_TIMEOUT_MS,
): Promise<{ ok: boolean; reason?: string }> {
  const name = assertion.viewToolName;
  const closed = {
    ok: false,
    reason: `The App closed before the check could call ${name}. Check that no earlier step closes or replaces it.`,
  };
  // The check reads the App it names, so that App is the one showing.
  if (harness.getMountedWidgetId() !== viewId && !(await harness.showMountedApp(viewId)))
    return closed;
  let listed: Awaited<ReturnType<McpAppViewTools["list"]>>;
  try {
    listed = await harness.viewTools.list();
  } catch (error) {
    if (!harness.isWidgetMounted(viewId)) return closed;
    logger.warn("[view-tool-check] couldn't list the App's tools", { error });
    return { ok: false, reason: "Couldn't read the tools the App publishes. Run the case again." };
  }
  if (!listed) return { ok: false, reason: "This run can't call an App's tools, so the check didn't run." };
  if (listed.viewId !== viewId) return closed;
  const tool = listed.tools.find((candidate) => candidate.name === name);
  if (!tool) return { ok: false, reason: missingTool(name, listed.tools.map((t) => t.name)) };
  if (tool.annotations?.readOnlyHint !== true) {
    return {
      ok: false,
      reason: `${name} can change the App, so a check cannot call it. Choose a read-only view tool.`,
    };
  }
  const args = assertion.arguments ?? {};
  if (!validateDeclaredArgs(tool.inputSchema, args).ok) {
    return { ok: false, reason: `The check's arguments don't fit the input ${name} accepts. Change them to match its input schema.` };
  }
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error("View tool check timed out")), timeoutMs);
  let result: ViewToolResult;
  try {
    result = await harness.viewTools.callForCheck(viewId, name, args, deadline.signal);
  } catch (error) {
    const seconds = Math.round(timeoutMs / 1000);
    // A call stopped mid-way leaves the App in an unknown state, so it is closed.
    if (deadline.signal.aborted) {
      const closedApp = harness.isWidgetMounted(viewId) ? "" : ", so MCPJam closed the App";
      return {
        ok: false,
        reason: `${name} didn't answer within ${seconds} seconds${closedApp}. Check that the tool returns a result.`,
      };
    }
    if (!harness.isWidgetMounted(viewId)) return closed;
    logger.warn("[view-tool-check] the App's tool call failed", { error });
    return { ok: false, reason: `Couldn't call ${name} in the App. Run the case again.` };
  } finally {
    clearTimeout(timer);
  }
  return compare(name, assertion, result);
}

function compare(
  name: string,
  assertion: ViewToolReturned,
  result: ViewToolResult,
): { ok: boolean; reason?: string } {
  const parts = answerParts(result);
  const answered = `The App answered ${clip(parts[0] ?? "nothing", SHOWN_ANSWER_CHARS)}.`;
  if (result.isError === true) return { ok: false, reason: `${name} returned an error. ${answered}` };
  if (assertion.fields !== undefined) {
    const structured = result.structuredContent ?? {};
    for (const [key, expected] of Object.entries(assertion.fields)) {
      const actual = Object.hasOwn(structured, key) ? structured[key] : undefined;
      if (isDeepStrictEqual(actual, expected)) continue;
      return {
        ok: false,
        reason: actual === undefined
          ? `${name} returned no ${key}. ${answered}`
          : `${name} returned ${key} ${shown(actual)}, not ${shown(expected)}. ${answered}`,
      };
    }
    return { ok: true };
  }
  const needle = assertion.contains;
  if (needle === undefined) {
    return { ok: false, reason: "viewToolReturned needs exactly one of fields or contains. Use fields to compare values, or contains to look for text." };
  }
  return parts.join("\n").includes(needle)
    ? { ok: true }
    : { ok: false, reason: `${name}'s answer doesn't contain ${shown(needle)}. ${answered}` };
}

/** The answer's structured content as JSON, then its text blocks. */
function answerParts(result: ViewToolResult): string[] {
  return [
    ...(result.structuredContent !== undefined ? [JSON.stringify(result.structuredContent)] : []),
    ...(result.content ?? []).flatMap((block) => (block.type === "text" ? [block.text] : [])),
  ];
}

function missingTool(name: string, published: string[]): string {
  if (!published.length) return `The App publishes no tools. Check that it registers ${name} when it opens.`;
  const listed = published.slice(0, SHOWN_TOOL_NAMES).join(", ");
  const more = published.length > SHOWN_TOOL_NAMES ? ` and ${published.length - SHOWN_TOOL_NAMES} more` : "";
  return `The App publishes no tool named ${name}. Its tools are ${listed}${more}.`;
}

function shown(value: unknown): string {
  return clip(JSON.stringify(value) ?? String(value), SHOWN_VALUE_CHARS);
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

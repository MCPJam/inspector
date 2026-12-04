import type { MCPClientCheckDefinition } from "../types.js";
import {
  gradeDeclaredListings,
  type ListingError,
} from "./capability-listings.js";
import {
  couldNotRunResult,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

const DECLARED_LISTS = [
  ["tools", "tools/list"],
  ["prompts", "prompts/list"],
  ["resources", "resources/list"],
] as const;

/**
 * S007. 2026-07-28 server/tools.mdx :62: "Servers that declare the `tools`
 * capability MUST respond to `tools/list` requests with the set of tools
 * currently available"; prompts.mdx :57 and resources.mdx :74 say the same.
 *
 * It grades the list calls the run already made, so it sends nothing itself.
 * Answers are classified as `capabilities-consistent` classified them when it
 * graded this rule: an error or a result that is not a list fails; no answer
 * (a timeout, a login wall, a gateway's 5xx) leaves it unknown.
 */
export const DECLARED_LIST_ANSWERED_CHECK: MCPClientCheckDefinition = {
  id: "modern-declared-list-answered",
  category: "core",
  title: "Declared Lists Answered",
  description:
    "A server that declares tools, prompts or resources answers that list call with the list.",
  async run(ctx) {
    const startedAt = Date.now();
    const capabilities = ctx.initializationInfo?.serverCapabilities as
      Record<string, unknown> | undefined;
    if (capabilities === undefined) {
      return couldNotRunResult(
        this,
        "The server's capabilities are unknown, so its declared lists could not be checked."
      );
    }

    const declared = DECLARED_LISTS.filter(
      ([capability]) => capabilities[capability] != null
    );
    if (declared.length === 0) {
      return notApplicableResult(
        this,
        "The server declares none of tools, prompts or resources, so there is no list call it must answer."
      );
    }

    const { answers } = gradeDeclaredListings(ctx, capabilities);
    const refused: Array<{ method: string; message: string }> = [];
    const unanswered: string[] = [];
    for (const [capability, method] of declared) {
      const answer = answers[method];
      if (answer === undefined) continue;
      if (answer.outcome === "no-answer") {
        unanswered.push(
          `The run got no answer to ${method} (${answer.message}), so whether the server answers it with the list is unknown.`
        );
        continue;
      }
      refused.push({
        method,
        message: `The server declares ${capability} but answered ${method} with ${describe(answer, ctx.listingErrors?.get(capability))}.`,
      });
    }

    if (refused.length > 0) {
      return failedResult(
        this,
        Date.now() - startedAt,
        `${refused.map(({ message }) => message).join(" ")} A server that declares a capability must answer its list call with the list, which may be empty.`,
        {
          refusedLists: refused.map(({ method }) => method),
          declaredListings: answers,
        }
      );
    }
    if (unanswered.length > 0) {
      return couldNotRunResult(this, unanswered.join(" "), {
        declaredListings: answers,
      });
    }
    return passedResult(this, Date.now() - startedAt, {
      answeredLists: declared.map(([, method]) => method),
    });
  },
};

function describe(
  answer: Exclude<ListingError, { outcome: "no-answer" }>,
  error: unknown
): string {
  if (answer.outcome === "unreadable") {
    return `a result that is not a list (${answer.message})`;
  }
  if (answer.code !== undefined) {
    return `JSON-RPC error ${answer.code} (${answer.message})`;
  }
  // On 2026-07-28 an unknown method is HTTP 404 with a -32601 body; the client
  // raises it as an HTTP error carrying the body text.
  const rpc = jsonRpcErrorIn(
    (error as { data?: { text?: unknown } } | undefined)?.data?.text
  );
  return rpc
    ? `HTTP ${answer.httpStatus} and JSON-RPC error ${rpc.code} (${rpc.message})`
    : `HTTP ${answer.httpStatus}`;
}

function jsonRpcErrorIn(
  text: unknown
): { code: number; message: string } | undefined {
  if (typeof text !== "string") return undefined;
  try {
    const error = (
      JSON.parse(text) as { error?: { code?: unknown; message?: unknown } }
    )?.error;
    return typeof error?.code === "number" && typeof error.message === "string"
      ? { code: error.code, message: error.message }
      : undefined;
  } catch {
    return undefined;
  }
}

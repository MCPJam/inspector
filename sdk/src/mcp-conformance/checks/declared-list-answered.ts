import { ProtocolError } from "@modelcontextprotocol/client";
import { isRequestTimeoutError } from "../../conformance-timeout.js";
import type { MCPClientCheckDefinition } from "../types.js";
import {
  couldNotRunResult,
  errorMessage,
  failedResult,
  notApplicableResult,
  passedResult,
} from "./helpers.js";

const INVALID_PARAMS = -32602;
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
 * A refusal (-32601, or any other JSON-RPC error) fails. -32602 does not: a
 * list may answer it for a bad cursor, which pagination checks grade. An
 * answer the client could not read, or a timeout, leaves it unknown.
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
      | Record<string, unknown>
      | undefined;
    if (capabilities === undefined) {
      return couldNotRunResult(
        this,
        "The server's capabilities are unknown, so its declared lists could not be checked."
      );
    }

    const declared = DECLARED_LISTS.filter(
      ([capability]) => capabilities[capability] !== undefined
    );
    if (declared.length === 0) {
      return notApplicableResult(
        this,
        "The server declares none of tools, prompts or resources, so there is no list call it must answer."
      );
    }

    const refused: Array<{ method: string; message: string }> = [];
    const unread: string[] = [];
    for (const [capability, method] of declared) {
      if (!ctx.listingErrors?.has(capability)) continue;
      const error = ctx.listingErrors.get(capability);
      // The manager hands a "method not found" refusal to onMethodUnavailable
      // and returns an empty list, so the listing is not marked unlisted.
      const refusedByServer =
        !ctx.unlisted?.includes(capability) ||
        (error instanceof ProtocolError && !isRequestTimeoutError(error));
      if (error instanceof ProtocolError && error.code === INVALID_PARAMS) {
        unread.push(
          `The server answered ${method} with ${describeRefusal(error)}, which a list may send for a bad cursor; pagination is graded elsewhere.`
        );
      } else if (refusedByServer) {
        refused.push({
          method,
          message: `The server declares ${capability} but answered ${method} with ${describeRefusal(error)}.`,
        });
      } else {
        unread.push(
          `The run could not read ${method} (${errorMessage(error)}), so whether the server answers it with the list is unknown.`
        );
      }
    }

    if (refused.length > 0) {
      return failedResult(
        this,
        Date.now() - startedAt,
        `${refused.map(({ message }) => message).join(" ")} A server that declares a capability must answer its list call with the list, which may be empty.`,
        { refusedLists: refused.map(({ method }) => method) }
      );
    }
    if (unread.length > 0) {
      return couldNotRunResult(this, unread.join(" "));
    }
    return passedResult(this, Date.now() - startedAt, {
      answeredLists: declared.map(([, method]) => method),
    });
  },
};

function describeRefusal(error: unknown): string {
  if (error instanceof ProtocolError) {
    return `JSON-RPC error ${error.code} (${errorMessage(error)})`;
  }
  // On 2026-07-28 an unknown method is HTTP 404 with a -32601 body, which the
  // client raises as an HTTP error carrying the status and the body text.
  const data = (error as { data?: { status?: unknown; text?: unknown } })?.data;
  if (typeof data?.status === "number") {
    const rpc = jsonRpcErrorIn(data.text);
    return rpc
      ? `HTTP ${data.status} and JSON-RPC error ${rpc.code} (${rpc.message})`
      : `HTTP ${data.status}`;
  }
  return `a refusal (${errorMessage(error)})`;
}

function jsonRpcErrorIn(
  text: unknown
): { code: number; message: string } | undefined {
  if (typeof text !== "string") return undefined;
  try {
    const error = (JSON.parse(text) as { error?: { code?: unknown; message?: unknown } })?.error;
    return typeof error?.code === "number" && typeof error.message === "string"
      ? { code: error.code, message: error.message }
      : undefined;
  } catch {
    return undefined;
  }
}

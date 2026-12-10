import type { Context } from "hono";
import { supportsProxyPlaygroundForms } from "../../utils/harness/harness-connection-profile.js";
import type { SealedHarnessProxyPolicy } from "../../utils/harness/harness-proxy-policy-seal.js";
import { isJsonRpcId } from "./harness-mcp-listen-relay.js";

// Earlier protocol revisions do not treat a closed response stream as cancellation.
export function postStreamCancellation(c: Context, signal?: AbortSignal) {
  return c.req.header("mcp-protocol-version") === "2026-07-28"
    ? signal
    : undefined;
}

function acceptsToolEventStream(accept: string | undefined): boolean {
  return (
    accept?.split(",").some((entry) => {
      const [mediaType, ...parameters] = entry
        .toLowerCase()
        .split(";")
        .map((part) => part.trim());
      const quality = parameters.find((part) => /^q\s*=/.test(part));
      return (
        mediaType === "text/event-stream" &&
        (quality === undefined || Number(quality.split("=")[1]) > 0)
      );
    }) ?? false
  );
}

/** Send headers before waiting on owned input; deliver only the original RPC reply. */
function streamHarnessToolReply(
  c: Context,
  run: (signal: AbortSignal) => Promise<object>,
): Response {
  const disconnected = new AbortController();
  const signal = AbortSignal.any([c.req.raw.signal, disconnected.signal]);
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(output) {
      const onAbort = () => {
        if (!disconnected.signal.aborted) output.close();
      };
      if (signal.aborted) return output.close();
      signal.addEventListener("abort", onAbort, { once: true });
      output.enqueue(encoder.encode(": connected\n\n"));
      try {
        const reply = await run(signal);
        if (signal.aborted) return;
        output.enqueue(
          encoder.encode(`event: message\ndata: ${JSON.stringify(reply)}\n\n`),
        );
        output.close();
      } catch (error) {
        if (!signal.aborted) output.error(error);
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    },
    cancel() {
      disconnected.abort();
    },
  });
  return c.body(body, 200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
    Vary: "Accept",
  });
}

export async function replyToHarnessMcpPost(
  c: Context,
  body: { method?: unknown; id?: unknown },
  {
    sealed,
    evalRun,
  }: { sealed?: SealedHarnessProxyPolicy | null; evalRun?: string },
  run: (signal?: AbortSignal) => Promise<object | undefined | null>,
): Promise<Response> {
  if (
    sealed?.playgroundForms &&
    !evalRun &&
    supportsProxyPlaygroundForms(sealed.profile) &&
    body.method === "tools/call" &&
    isJsonRpcId(body.id) &&
    acceptsToolEventStream(c.req.header("accept"))
  ) {
    return streamHarnessToolReply(c, async (signal) => {
      const reply = await run(signal);
      if (reply && !(reply instanceof Response)) return reply;
      // Revocation can follow the SSE headers, when an HTTP error is no longer possible.
      return {
        jsonrpc: "2.0",
        id: body.id,
        error: {
          code: -32000,
          message: "harness proxy request no longer authorized",
        },
      };
    });
  }
  const reply = await run();
  if (reply instanceof Response) return reply;
  return reply ? c.json(reply) : c.body("Accepted", 202);
}

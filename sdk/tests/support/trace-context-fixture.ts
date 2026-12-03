/**
 * A dual-era fixture that reports the trace context each `tools/call` carried,
 * so a test or a QA run can compare what the server received with the ids
 * MCPJam exports for the call's tool span.
 *
 *   - `echo_meta` returns the request's `traceparent` and its sorted `_meta`
 *     keys as JSON text.
 *   - `confirm_meta` asks the user a question first, on 2026-07-28 only: it
 *     answers `input_required` and completes on the retry, returning the
 *     `traceparent` of every leg it saw for that `topic`.
 *   - `slow_meta` waits `ms` before answering, for a turn stopped mid-call.
 *
 * `onCall` sees every `tools/call` as it arrives, before a slow one answers.
 * Serve it on a port with `serve-trace-context-fixture.ts`.
 */

import {
  acceptedContent,
  createMcpHandler,
  inputRequired,
  McpServer,
} from "@modelcontextprotocol/server";
import { z } from "zod";

export const TRACE_CONTEXT_FIXTURE_INFO = {
  name: "mcpjam-trace-context-fixture",
  version: "1.0.0",
} as const;

export interface TraceContextFixtureCall {
  tool: string;
  /** The request `_meta` the handler saw, envelope keys lifted out. */
  meta: Record<string, unknown>;
  /** Present on a 2026-07-28 request only. */
  envelopeKeys: string[];
  args: Record<string, unknown>;
}

export interface TraceContextFixtureOptions {
  onCall?: (call: TraceContextFixtureCall) => void;
}

function describeMeta(meta: Record<string, unknown>) {
  return {
    traceparent: meta.traceparent ?? null,
    metaKeys: Object.keys(meta).sort(),
  };
}

const answerSchema = {
  type: "object" as const,
  properties: { answer: { type: "string" as const } },
  required: ["answer"],
};

/** `confirm_meta` legs by topic; one process serves every request. */
type Legs = Map<string, unknown[]>;

export function buildTraceContextFixtureServer(
  options: TraceContextFixtureOptions = {},
  legs: Legs = new Map()
): McpServer {
  const server = new McpServer(TRACE_CONTEXT_FIXTURE_INFO, {
    capabilities: { tools: {} },
  });

  const record = (
    tool: string,
    args: Record<string, unknown>,
    ctx: {
      mcpReq: { _meta?: Record<string, unknown>; envelope?: object };
    }
  ): Record<string, unknown> => {
    const meta = { ...(ctx.mcpReq._meta ?? {}) };
    options.onCall?.({
      tool,
      meta,
      envelopeKeys: Object.keys(ctx.mcpReq.envelope ?? {}).sort(),
      args,
    });
    return meta;
  };

  server.registerTool(
    "echo_meta",
    {
      description:
        "Returns the trace context (traceparent) and the _meta keys this call carried.",
      inputSchema: { note: z.string().optional() },
    },
    async (args, ctx) => {
      const meta = record("echo_meta", args, ctx);
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(describeMeta(meta)) },
        ],
      };
    }
  );

  server.registerTool(
    "confirm_meta",
    {
      description:
        "Asks the user to confirm, then returns the traceparent of every request leg it saw for this topic.",
      inputSchema: { topic: z.string() },
    },
    async (args, ctx) => {
      const meta = record("confirm_meta", args, ctx);
      const seen = legs.get(args.topic) ?? [];
      seen.push(meta.traceparent ?? null);
      legs.set(args.topic, seen);
      const done = (answer: unknown) => {
        legs.delete(args.topic);
        return {
          content: [
            {
              type: "text" as const,
              text: JSON.stringify({ answer, legs: seen }),
            },
          ],
        };
      };
      if (ctx.mcpReq.envelope === undefined) {
        legs.delete(args.topic);
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: "confirm_meta asks with input_required: connect on 2026-07-28.",
            },
          ],
        };
      }
      const answered = acceptedContent<{ answer: string }>(
        ctx.mcpReq.inputResponses,
        "q"
      );
      if (answered) return done(answered.answer);
      return inputRequired({
        inputRequests: {
          q: inputRequired.elicit({
            message: `Confirm ${args.topic}?`,
            requestedSchema: answerSchema,
          }),
        },
      });
    }
  );

  server.registerTool(
    "slow_meta",
    {
      description:
        "Waits ms milliseconds (default 20000), then returns the traceparent this call carried.",
      inputSchema: { ms: z.number().int().min(0).max(120_000).optional() },
    },
    async (args, ctx) => {
      const meta = record("slow_meta", args, ctx);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, args.ms ?? 20_000);
        ctx.mcpReq.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      return {
        content: [
          { type: "text" as const, text: JSON.stringify(describeMeta(meta)) },
        ],
      };
    }
  );

  return server;
}

/** Serves both eras: 2026-07-28 per request, 2025 revisions statelessly. */
export function createTraceContextFixtureHandler(
  options: TraceContextFixtureOptions = {}
) {
  const legs: Legs = new Map();
  return createMcpHandler(() => buildTraceContextFixtureServer(options, legs));
}

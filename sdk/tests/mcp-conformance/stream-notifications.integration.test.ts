/**
 * S494 (`modern-stream-notifications-relate-to-request`), run through the
 * public runner against a scripted 2026-07-28 server.
 *
 * 2026-07-28 basic/transports/streamable-http.mdx, about the notifications a
 * server sends on the SSE stream that answers a request, before the final
 * response: "These notifications **MUST** relate to the originating client
 * request."
 *
 * The tests cover the rubric rows (P1, F1, S1, W1), the near misses, and what
 * goes on the wire: the headers, the order and the number of requests.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import {
  STREAM_NOTIFICATIONS_PROGRESS_TOKEN,
  UNRELATED_NOTIFICATION_METHODS,
} from "../../src/mcp-conformance/checks/stream-notifications.js";
import {
  REGION_TOOL,
  regionServerFetch,
  type RegionServerLog,
} from "../support/region-tool-server.js";

const ID: MCPCheckId = "modern-stream-notifications-relate-to-request";
const TOOL = "emit-log";
const LOG_LEVEL_KEY = "io.modelcontextprotocol/logLevel";

type Message = Record<string, unknown>;

const log = (level = "debug"): Message => ({
  jsonrpc: "2.0",
  method: "notifications/message",
  params: { level, logger: TOOL, data: `a ${level} log` },
});
const progress = (progressToken: unknown): Message => ({
  jsonrpc: "2.0",
  method: "notifications/progress",
  params: { progressToken, progress: 1 },
});
const listChanged: Message = {
  jsonrpc: "2.0",
  method: "notifications/tools/list_changed",
};

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

interface Script {
  /** Messages the tool call streams before its result. */
  before?: Message[];
  /** Messages the tool call streams after its result. */
  after?: Message[];
  /** Answer the tool call with a plain JSON result, not a stream. */
  jsonResult?: boolean;
  /** HTTP status of the tool call's answer. */
  callStatus?: number;
  /** Answer the tool call with this plain JSON body, as it is. */
  callBody?: unknown;
  /** Answer the tool call with an HTML page at this status (a gateway). */
  callGateway?: number;
  /** The tool call never answers, so the check's timer ends it. */
  callHangs?: boolean;
  /** Every request answers 401 (a login wall). */
  loginWall?: boolean;
}

interface Seen {
  method: string;
  headers: Record<string, string>;
  body: { id?: unknown; params?: Record<string, unknown> };
}

function sse(messages: Message[], status: number): Response {
  return new Response(
    messages.map((message) => `data: ${JSON.stringify(message)}\n\n`).join(""),
    { status, headers: { "Content-Type": "text/event-stream" } }
  );
}

/** A 2026-07-28 server with one tool, `emit-log`, that follows `script`. */
function scriptedServer(script: Script, seen: Seen[]): typeof fetch {
  return async (_input, init) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = JSON.parse(String(init?.body)) as Seen["body"] & {
      method: string;
    };
    seen.push({ method: body.method, headers, body });
    if (script.loginWall) {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    const ok = (result: Message) => ({
      jsonrpc: "2.0",
      id: body.id,
      result: {
        resultType: "complete",
        ttlMs: 0,
        cacheScope: "public",
        ...result,
      },
    });
    switch (body.method) {
      case "server/discover":
        return Response.json(
          ok({
            supportedVersions: ["2026-07-28"],
            capabilities: { tools: {}, logging: {} },
          })
        );
      case "tools/list":
        return Response.json(
          ok({
            tools: [
              { name: TOOL, inputSchema: { type: "object", properties: {} } },
            ],
          })
        );
      case "tools/call": {
        if (script.callHangs) {
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(
                new DOMException("The operation was aborted.", "AbortError")
              )
            );
          });
        }
        if (script.callGateway) {
          return new Response("<html>Bad gateway</html>", {
            status: script.callGateway,
            headers: { "Content-Type": "text/html" },
          });
        }
        const status = script.callStatus ?? 200;
        if (script.callBody !== undefined) {
          return Response.json(script.callBody, { status });
        }
        const result = ok({ content: [{ type: "text", text: "done" }] });
        if (script.jsonResult) return Response.json(result, { status });
        return sse(
          [...(script.before ?? []), result, ...(script.after ?? [])],
          status
        );
      }
      default:
        return Response.json(
          {
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32601, message: "Method not found" },
          },
          { status: 404 }
        );
    }
  };
}

async function run(
  script: Script,
  options: {
    protocolVersion?: string;
    checkTimeout?: number;
    logProbe?: { toolName: string } | null;
    streamNotificationsProbe?: { toolName: string };
  } = {}
): Promise<{ check: MCPCheckResult; seen: Seen[]; calls: Seen[] }> {
  const seen: Seen[] = [];
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.protocolVersion ?? "2026-07-28",
    checkIds: [ID],
    readinessIds: [],
    checkTimeout: options.checkTimeout ?? 5_000,
    ...(options.logProbe === null
      ? {}
      : { logProbe: options.logProbe ?? { toolName: TOOL } }),
    ...(options.streamNotificationsProbe
      ? { streamNotificationsProbe: options.streamNotificationsProbe }
      : {}),
    fetchFn: scriptedServer(script, seen),
  }).run();
  const check = result.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`check ${ID} not found`);
  return {
    check,
    seen,
    calls: seen.filter((entry) => entry.method === "tools/call"),
  };
}

describe("S494 stream notifications belong to the request (2026-07-28)", () => {
  describe("rubric rows", () => {
    it("P1: passes when the stream holds only notifications for the request", async () => {
      const { check, calls } = await run({
        before: [
          log("debug"),
          progress(STREAM_NOTIFICATIONS_PROGRESS_TOKEN),
          log("error"),
        ],
      });
      expect([check.status, check.error?.message]).toEqual([
        "passed",
        undefined,
      ]);
      expect(check.details).toMatchObject({
        probedTool: TOOL,
        notificationCount: 3,
        notificationMethods: [
          "notifications/message",
          "notifications/progress",
        ],
      });
      expect(calls).toHaveLength(1);
    });

    it.each(UNRELATED_NOTIFICATION_METHODS)(
      "F1: fails on %s before the response",
      async (method) => {
        const { check, calls } = await run({
          before: [log(), { jsonrpc: "2.0", method }],
        });
        expect(check.status).toBe("failed");
        expect(check.error?.message).toBe(
          `The stream answering tools/call ${TOOL} carried 1 notification(s) about something other than that request: ${method}`
        );
        expect(check.details?.unrelatedNotifications).toEqual([method]);
        expect(calls).toHaveLength(1);
      }
    );

    it("F1: fails on progress for a token the request did not carry", async () => {
      const { check } = await run({ before: [progress("someone-else")] });
      expect(check.status).toBe("failed");
      expect(check.error?.message).toContain(
        'notifications/progress for token "someone-else"'
      );
    });

    it.each([
      ["a stream with only the result", {}],
      ["a plain JSON result", { jsonResult: true }],
    ] as Array<[string, Script]>)(
      "S1: is not applicable on %s",
      async (_label, script) => {
        const { check, calls } = await run(script);
        expect(verdict(check)).toBe("not-applicable");
        expect(check.error?.message).toContain("nothing to judge");
        expect(calls).toHaveLength(1);
      }
    );

    it("W1: is a login gap behind a login wall, at no cost", async () => {
      const { check } = await run({ loginWall: true });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.details).toMatchObject({
        authorizationRequired: true,
        missingInput: "login",
      });
    });

    it.each(["2025-11-25", "2025-06-18", "2025-03-26"])(
      "is not applicable on %s, and calls no tool",
      async (protocolVersion) => {
        const { check, calls } = await run(
          { before: [listChanged] },
          { protocolVersion }
        );
        expect(verdict(check)).toBe("not-applicable");
        expect(calls).toEqual([]);
      }
    );
  });

  describe("what goes on the wire", () => {
    it("sends one tools/call, after discovery, with the standard headers", async () => {
      const { check, seen, calls } = await run({ before: [log()] });
      expect(check.status).toBe("passed");
      expect(seen[0]?.method).toBe("server/discover");
      expect(seen.at(-1)?.method).toBe("tools/call");
      expect(calls).toHaveLength(1);
      expect(calls[0].headers).toMatchObject({
        "mcp-method": "tools/call",
        "mcp-name": TOOL,
        "mcp-protocol-version": "2026-07-28",
        "content-type": "application/json",
      });
      expect(calls[0].headers.accept).toContain("text/event-stream");
      expect(calls[0].headers.accept).toContain("application/json");
    });

    it("asks for logs and names its own progress token in the body", async () => {
      const { calls } = await run({ before: [log()] });
      const meta = calls[0].body.params?._meta as Record<string, unknown>;
      expect(calls[0].body.params?.name).toBe(TOOL);
      expect(meta[LOG_LEVEL_KEY]).toBe("debug");
      expect(meta.progressToken).toBe(STREAM_NOTIFICATIONS_PROGRESS_TOKEN);
    });

    it("calls its own tool instead of the shared logging tool", async () => {
      const { check, calls } = await run(
        { before: [log()] },
        {
          logProbe: { toolName: "other-tool" },
          streamNotificationsProbe: { toolName: TOOL },
        }
      );
      expect(check.status).toBe("passed");
      expect(calls.map((call) => call.body.params?.name)).toEqual([TOOL]);
    });

    it("needs a tool to call: a setup gap, and no call is sent", async () => {
      const { check, calls } = await run(
        { before: [log()] },
        { logProbe: null }
      );
      expect(verdict(check)).toBe("could-not-run");
      expect(check.details?.missingInput).toBe("logProbe");
      expect(calls).toEqual([]);
    });
  });

  describe("near misses", () => {
    it("passes on a change notification sent after the response", async () => {
      const { check } = await run({ before: [log()], after: [listChanged] });
      expect(check.status).toBe("passed");
    });

    it("passes on a method the spec does not place elsewhere", async () => {
      const { check } = await run({
        before: [{ jsonrpc: "2.0", method: "notifications/vendor/thing" }],
      });
      expect(check.status).toBe("passed");
    });

    it("does not judge a stream message with no jsonrpc marker", async () => {
      const { check } = await run({
        before: [{ method: "notifications/tools/list_changed" }],
      });
      expect(verdict(check)).toBe("not-applicable");
    });

    it.each([200, 400])(
      "never fails on a plain JSON body shaped like a notification (HTTP %i)",
      async (callStatus) => {
        for (const callBody of [listChanged, { method: listChanged.method }]) {
          const { check } = await run({ callStatus, callBody });
          expect(verdict(check)).toBe("could-not-run");
        }
      }
    );
  });

  describe("a -32020 that is not this call's answer", () => {
    const headerMismatch = (id: unknown): Message => ({
      jsonrpc: "2.0",
      id,
      error: { code: -32020, message: "Header mismatch" },
    });

    it("passes, sending once, when -32020 sits in a custom SSE event", async () => {
      const seen: Seen[] = [];
      const base = scriptedServer({}, seen);
      const result = await new MCPConformanceTest({
        serverUrl: "http://localhost/mcp",
        protocolVersion: "2026-07-28",
        checkIds: [ID],
        readinessIds: [],
        checkTimeout: 5_000,
        logProbe: { toolName: TOOL },
        fetchFn: async (input, init) => {
          const body = JSON.parse(String(init?.body));
          if (body.method !== "tools/call") return base(input, init);
          seen.push({ method: body.method, headers: {}, body });
          const own = {
            jsonrpc: "2.0",
            id: body.id,
            result: { resultType: "complete", content: [] },
          };
          return new Response(
            `event: diagnostic\ndata: ${JSON.stringify(headerMismatch(body.id))}\n\n` +
              `data: ${JSON.stringify(log())}\n\ndata: ${JSON.stringify(own)}\n\n`,
            { status: 400, headers: { "Content-Type": "text/event-stream" } }
          );
        },
      }).run();
      const check = result.checks.find((entry) => entry.id === ID)!;
      expect(check.status).toBe("passed");
      expect(
        seen.filter((entry) => entry.method === "tools/call")
      ).toHaveLength(1);
    });

    it("passes, sending once, when -32020 answers another request id", async () => {
      const { check, calls } = await run({
        callStatus: 400,
        before: [headerMismatch("someone-else"), log()],
      });
      expect(check.status).toBe("passed");
      expect(calls).toHaveLength(1);
    });
  });

  describe("HTTP status and the layer in front of the server", () => {
    it("passes a finished result at a non-2xx status: the request ran", async () => {
      const { check } = await run({ before: [log()], callStatus: 400 });
      expect([check.status, check.error?.message]).toEqual([
        "passed",
        undefined,
      ]);
    });

    it("fails an unrelated notification on a non-2xx stream too", async () => {
      const { check } = await run({ before: [listChanged], callStatus: 400 });
      expect(check.status).toBe("failed");
    });

    it("could not run when something in front of the server answers the call", async () => {
      const { check, seen, calls } = await run({ callGateway: 502 });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain(
        `tools/call ${TOOL} returned HTTP 502 with no JSON-RPC error body`
      );
      expect(calls).toHaveLength(1);
      // The gateway's answer says nothing about the arguments: no relist.
      expect(seen.at(-1)?.method).toBe("tools/call");
    });

    it("could not run when the call gets no answer before the timer ends", async () => {
      const { check, calls } = await run(
        { callHangs: true },
        { checkTimeout: 200 }
      );
      expect(verdict(check)).toBe("could-not-run");
      expect(check.status).not.toBe("failed");
      // A call that got no answer is not sent again.
      expect(calls).toHaveLength(1);
    });
  });

  describe("a call refused for its headers (-32020)", () => {
    async function runRegion(options: Parameters<typeof regionServerFetch>[0]) {
      const lines: RegionServerLog = [];
      const result = await new MCPConformanceTest({
        serverUrl: "http://localhost/mcp",
        protocolVersion: "2026-07-28",
        checkIds: [ID],
        readinessIds: [],
        checkTimeout: 5_000,
        streamNotificationsProbe: {
          toolName: REGION_TOOL,
          arguments: { region: "eu" },
        },
        fetchFn: regionServerFetch(options, lines),
      }).run();
      const check = result.checks.find((entry) => entry.id === ID);
      if (!check) throw new Error(`check ${ID} not found`);
      return {
        check,
        calls: lines.filter((line) => line.startsWith("tools/call")),
      };
    }

    it("mirrors the Mcp-Param header, so a conforming server is called once", async () => {
      const { check, calls } = await runRegion({});
      expect(verdict(check)).toBe("not-applicable");
      expect(calls).toEqual(["tools/call Mcp-Param-Region=eu"]);
    });

    it("sends the call once: a refusal is not sent again", async () => {
      const { check, calls } = await runRegion({
        alwaysRefuse: true,
        logOnRefusal: true,
      });
      expect(verdict(check)).toBe("could-not-run");
      expect(calls).toEqual(["tools/call Mcp-Param-Region=eu"]);
      expect(check.details).toMatchObject({
        httpStatus: 400,
        jsonRpcCode: -32020,
      });
    });

    it("sends the call once even when the listing never marked the header", async () => {
      // A stale schema gives no header; the server refuses; no relist, no retry.
      const { check, calls } = await runRegion({ listingsWithoutTheMark: 99 });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.details).toMatchObject({
        httpStatus: 400,
        jsonRpcCode: -32020,
      });
      expect(calls).toEqual(["tools/call Mcp-Param-Region=(none)"]);
    });
  });
});

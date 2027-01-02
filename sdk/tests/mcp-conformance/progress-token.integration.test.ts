/**
 * audit-23a (`progress-token-from-active-request`): "Progress notifications
 * **MUST** only reference tokens that: - Were provided in an active request"
 * (2025-03-26 basic/utilities/progress.mdx:58-59, 2025-06-18 and 2025-11-25
 * :60-61, 2026-07-28 basic/patterns/progress.mdx:69-70).
 *
 * The whole runner is driven against a scripted server that speaks both wires:
 * a 2025 session (`initialize`, `initialized`, the call, `DELETE`) and the
 * 2026-07-28 `server/discover`, a `subscriptions/listen` stream and a
 * stateless call. A `tools/call` is answered as an event stream: the progress
 * notifications first, the result last.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
} from "../../src/mcp-conformance/index.js";
import {
  PROTOCOL_CHECK_INTRUSIVENESS,
  isBackgroundSafeCheck,
} from "../../src/server-features/check-intrusiveness.js";
import { checkRef } from "../../src/server-features/check-map/index.js";
import { conformanceCheckSourceUrl } from "../../src/conformance-sources.js";
import { isTimedOutCheck } from "../../src/conformance-timeout.js";

const ID: MCPCheckId = "progress-token-from-active-request";
const TOOL = "hello";
const TOKEN = "mcpjam-progress-token-1";
const VERSIONS = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;
type Version = (typeof VERSIONS)[number];

interface ServerOptions {
  /** How many progress notifications carry the call's own token. */
  own?: number;
  /** Tokens of progress notifications sent after the call's own. */
  others?: unknown[];
  /** Answer the call with this JSON-RPC error after the notifications. */
  callError?: { status: number; code: number };
  /** Answer the call with an HTML page at this status (a gateway). */
  callGateway?: number;
  /** Every request answers 401 with no JSON-RPC body (a login wall). */
  loginWall?: boolean;
  /** Leave `tools` out of the advertised capabilities. */
  noTools?: boolean;
  /** (2026-07-28) Tokens of progress sent on the listen stream. */
  listenTokens?: unknown[];
  /** (2026-07-28) The listen stream breaks after its frames. */
  listenBreaks?: boolean;
  /** (2026-07-28) The listen request never reaches the server. */
  listenUnreachable?: boolean;
  /** Send the progress and the answer as one JSON-RPC batch in one event. */
  batch?: boolean;
  /** Send the progress, then keep the call open with no answer. */
  hang?: boolean;
  /** Send the progress, then hand the answer to polling with `retry: 1000`. */
  pollLater?: boolean;
}

interface Sent {
  method: string;
  params?: Record<string, unknown>;
  sessionId?: string;
}

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

const sse = (frames: unknown[], status = 200) =>
  new Response(
    frames
      .map((frame) => `event: message\ndata: ${JSON.stringify(frame)}\n\n`)
      .join(""),
    { status, headers: { "Content-Type": "text/event-stream" } }
  );

const progress = (progressToken: unknown, value: number) => ({
  jsonrpc: "2.0",
  method: "notifications/progress",
  params: { progressToken, progress: value },
});

function progressServer(options: ServerOptions, sent: Sent[]): typeof fetch {
  return async (_input, init) => {
    const method = String(init?.method ?? "GET");
    if (options.loginWall) {
      return new Response("Sign in", { status: 401 });
    }
    if (method !== "POST") {
      sent.push({ method });
      return new Response(null, { status: method === "DELETE" ? 200 : 405 });
    }
    const headers = new Headers(init?.headers);
    const message = JSON.parse(String(init?.body)) as {
      id?: unknown;
      method: string;
      params?: Record<string, unknown>;
    };
    sent.push({
      method: message.method,
      params: message.params,
      sessionId: headers.get("mcp-session-id") ?? undefined,
    });
    if (message.id === undefined) return new Response(null, { status: 202 });

    const modern = headers.get("mcp-protocol-version") === "2026-07-28";
    const capabilities = options.noTools
      ? {}
      : { tools: { listChanged: true } };
    const json = (body: Record<string, unknown>, extra: HeadersInit = {}) =>
      new Response(
        JSON.stringify({ jsonrpc: "2.0", id: message.id, ...body }),
        {
          status: 200,
          headers: { "Content-Type": "application/json", ...extra },
        }
      );
    const complete = (result: Record<string, unknown>) =>
      modern
        ? { resultType: "complete", ttlMs: 0, cacheScope: "public", ...result }
        : result;

    switch (message.method) {
      case "initialize": {
        const version = (message.params?.protocolVersion as string) ?? "";
        return json(
          {
            result: {
              protocolVersion: version,
              capabilities,
              serverInfo: { name: "progress-fixture", version: "1.0.0" },
            },
          },
          { "mcp-session-id": "session-1" }
        );
      }
      case "server/discover":
        return json({
          result: complete({ supportedVersions: ["2026-07-28"], capabilities }),
        });
      case "tools/list":
        return json({
          result: complete({
            tools: [
              { name: TOOL, inputSchema: { type: "object", properties: {} } },
            ],
          }),
        });
      case "subscriptions/listen": {
        if (options.listenUnreachable) throw new TypeError("fetch failed");
        const frames = [
          {
            jsonrpc: "2.0",
            method: "notifications/subscriptions/acknowledged",
            params: {
              notifications: { toolsListChanged: true },
              _meta: { "io.modelcontextprotocol/subscriptionId": message.id },
            },
          },
          ...(options.listenTokens ?? []).map((token) => progress(token, 1)),
        ];
        if (!options.listenBreaks) return sse(frames);
        const body = frames
          .map((frame) => `event: message\ndata: ${JSON.stringify(frame)}\n\n`)
          .join("");
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(body));
            },
            pull(controller) {
              controller.error(new Error("connection reset"));
            },
          }),
          { status: 200, headers: { "Content-Type": "text/event-stream" } }
        );
      }
      case "tools/call": {
        if (options.callGateway) {
          return new Response("<html>Bad gateway</html>", {
            status: options.callGateway,
            headers: { "Content-Type": "text/html" },
          });
        }
        const meta = (message.params?._meta ?? {}) as Record<string, unknown>;
        const frames = [
          ...Array.from({ length: options.own ?? 0 }, (_, index) =>
            progress(meta.progressToken, index + 1)
          ),
          ...(options.others ?? []).map((token, index) =>
            progress(token, index + 1)
          ),
        ];
        const answer = options.callError
          ? {
              jsonrpc: "2.0",
              id: message.id,
              error: { code: options.callError.code, message: "Tool failed" },
            }
          : {
              jsonrpc: "2.0",
              id: message.id,
              result: complete({ content: [{ type: "text", text: "Done" }] }),
            };
        const status = options.callError?.status ?? 200;
        if (options.pollLater) {
          // The stream closes with no answer and asks for a call-back later
          // than the check's deadline allows.
          const body = frames
            .map(
              (frame, index) =>
                `id: ev-${index + 1}\nretry: 1000\nevent: message\ndata: ${JSON.stringify(frame)}\n\n`
            )
            .join("");
          return new Response(body, {
            status,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        if (options.hang) {
          // The progress arrives, then the tool works past the deadline.
          const body = frames
            .map(
              (frame) => `event: message\ndata: ${JSON.stringify(frame)}\n\n`
            )
            .join("");
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(body));
                init?.signal?.addEventListener("abort", () =>
                  controller.error(new DOMException("aborted", "AbortError"))
                );
              },
            }),
            { status, headers: { "Content-Type": "text/event-stream" } }
          );
        }
        return options.batch
          ? sse([[...frames, answer]], status)
          : sse([...frames, answer], status);
      }
      default:
        return json({ error: { code: -32601, message: "Method not found" } });
    }
  };
}

async function run(options: {
  version: Version;
  server?: ServerOptions;
  /** The check's tool; `null` picks none. */
  progressProbe?: {
    toolName: string;
    arguments?: Record<string, unknown>;
  } | null;
  checkTimeout?: number;
  /** The check's own tool: absent uses `progressProbe`, `null` none. */
  ownProbe?: { toolName: string } | null;
}): Promise<{ check: MCPCheckResult; sent: Sent[] }> {
  const sent: Sent[] = [];
  const progressProbe =
    options.progressProbe === undefined
      ? { toolName: TOOL }
      : options.progressProbe;
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.version,
    checkIds: [ID],
    readinessIds: [],
    checkTimeout: options.checkTimeout ?? 5_000,
    ...(progressProbe ? { progressProbe } : {}),
    ...(options.ownProbe !== undefined
      ? { progressTokenFromActiveRequestProbe: options.ownProbe }
      : {}),
    fetchFn: progressServer(options.server ?? {}, sent),
    __suppressTelemetry: true,
  }).run();
  const check = result.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`no result for ${ID}`);
  return { check, sent };
}

const sentOf = (sent: Sent[], method: string) =>
  sent.filter((entry) => entry.method === method);
const calls = (sent: Sent[]) => sentOf(sent, "tools/call");

describe.each(VERSIONS)(
  "audit-23a progress token from active request (%s)",
  (version) => {
    it("P1: passes when every progress notification uses the call's token", async () => {
      const { check, sent } = await run({ version, server: { own: 2 } });

      expect(verdict(check)).toBe("passed");
      expect(check.details).toMatchObject({
        probedTool: TOOL,
        progressToken: TOKEN,
        progressTokens: [TOKEN, TOKEN],
      });
      expect(calls(sent)).toHaveLength(1);
      const meta = calls(sent)[0]!.params?._meta as Record<string, unknown>;
      expect(meta.progressToken).toBe(TOKEN);
      if (version === "2026-07-28") {
        // The token rides next to the request envelope, which stays whole.
        expect(meta["io.modelcontextprotocol/protocolVersion"]).toBe(
          "2026-07-28"
        );
      }
    });

    it("F1: fails when progress uses a token no open request gave", async () => {
      const { check, sent } = await run({
        version,
        server: { others: ["nobody"] },
      });

      expect(verdict(check)).toBe("failed");
      expect(check.error?.message).toBe(
        `MCPJam called hello with progressToken "${TOKEN}". The server sent notifications/progress for progressToken "nobody", which no open request gave. Progress notifications must only use a token from an active request.`
      );
      expect(check.details).toMatchObject({ foreignTokens: ["nobody"] });
      expect(calls(sent)).toHaveLength(1);
    });

    it("S1: is not applicable when the tool sends no progress", async () => {
      const { check, sent } = await run({ version });

      expect(verdict(check)).toBe("not-applicable");
      expect(check.error?.message).toBe(
        "hello sent no progress notification, so there is no progress token to check. To run this check, pick a tool that reports progress."
      );
      expect(calls(sent)).toHaveLength(1);
    });

    it("W1: is a gray setup gap behind a login wall", async () => {
      const { check } = await run({ version, server: { loginWall: true } });

      expect(verdict(check)).toBe("could-not-run");
      expect(check.details).toMatchObject({ missingInput: "login" });
    });

    it("is a gray setup gap with no tool picked, and calls nothing", async () => {
      const { check, sent } = await run({ version, progressProbe: null });

      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain("No progressProbe was given");
      expect(check.details).toMatchObject({ missingInput: "progressProbe" });
      expect(calls(sent)).toHaveLength(0);
    });

    it("calls its own tool, not the shared progress tool", async () => {
      const { check, sent } = await run({
        version,
        server: { own: 1 },
        progressProbe: { toolName: "shared" },
        ownProbe: { toolName: TOOL },
      });

      expect(verdict(check)).toBe("passed");
      expect(check.details).toMatchObject({ probedTool: TOOL });
      expect(calls(sent).map((call) => call.params?.name)).toEqual([TOOL]);
    });

    it("is a gray setup gap when its own tool is Not set, even with a shared tool", async () => {
      const { check, sent } = await run({ version, ownProbe: null });

      expect(verdict(check)).toBe("could-not-run");
      expect(check.details).toMatchObject({ missingInput: "progressProbe" });
      expect(calls(sent)).toHaveLength(0);
    });

    it("fails when a foreign token follows the call's own", async () => {
      const { check } = await run({
        version,
        server: { own: 1, others: ["nobody", 7] },
      });

      expect(verdict(check)).toBe("failed");
      expect(check.error?.message).toContain(
        'for progressToken "nobody", 7, which no open request gave'
      );
      expect(check.details).toMatchObject({ foreignTokens: ["nobody", 7] });
    });
  }
);

describe("audit-23a near misses on 2025-11-25 and 2026-07-28", () => {
  const both = ["2025-11-25", "2026-07-28"] as const;

  it.each(both)(
    "fails on a foreign token even when the call ends in an error (%s)",
    async (version) => {
      const { check } = await run({
        version,
        server: {
          others: ["nobody"],
          callError: { status: 200, code: -32603 },
        },
      });

      expect(verdict(check)).toBe("failed");
    }
  );

  it.each(both)(
    "passes on the call's own token even when the call ends in an error (%s)",
    async (version) => {
      const { check } = await run({
        version,
        server: { own: 1, callError: { status: 200, code: -32603 } },
      });

      expect(verdict(check)).toBe("passed");
    }
  );

  it.each(both)(
    "could not run when the call fails with no progress (%s)",
    async (version) => {
      const { check } = await run({
        version,
        server: { callError: { status: 200, code: -32603 } },
      });

      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toBe(
        "tools/call hello was refused with HTTP 200 and -32603 (Tool failed), so which progress tokens the server uses is unknown."
      );
    }
  );

  it.each(both)(
    "could not run when a gateway answers the call (%s)",
    async (version) => {
      const { check } = await run({ version, server: { callGateway: 502 } });

      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain(
        "something in front of the server"
      );
      expect(check.details).not.toHaveProperty("missingInput");
    }
  );

  it.each(both)(
    "is not applicable without the tools capability, and calls nothing (%s)",
    async (version) => {
      const { check, sent } = await run({
        version,
        server: { own: 1, noTools: true },
      });

      expect(verdict(check)).toBe("not-applicable");
      expect(calls(sent)).toHaveLength(0);
    }
  );

  it.each(both)(
    "calls the picked tool once, with its arguments (%s)",
    async (version) => {
      const { check, sent } = await run({
        version,
        server: { own: 1 },
        progressProbe: { toolName: TOOL, arguments: { steps: 2 } },
      });

      expect(verdict(check)).toBe("passed");
      expect(calls(sent)).toHaveLength(1);
      expect(calls(sent)[0]!.params?.arguments).toEqual({ steps: 2 });
    }
  );
});

describe("audit-23a on the 2026-07-28 listen stream", () => {
  it("F1: fails on progress the listen stream carries, before calling the tool", async () => {
    const { check, sent } = await run({
      version: "2026-07-28",
      server: { listenTokens: ["listen"] },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toBe(
      `MCPJam's subscriptions/listen request gave no progress token, but its stream carried notifications/progress for progressToken "listen", which no open request gave. Progress notifications must only use a token from an active request.`
    );
    expect(check.details).toMatchObject({
      stream: "subscriptions/listen",
      foreignTokens: ["listen"],
    });
    expect(sentOf(sent, "subscriptions/listen")).toHaveLength(1);
    expect(
      sentOf(sent, "subscriptions/listen")[0]!.params?._meta
    ).not.toHaveProperty("progressToken");
    expect(calls(sent)).toHaveLength(0);
  });

  it("F1: still fails on progress read before the listen stream broke", async () => {
    const { check } = await run({
      version: "2026-07-28",
      server: { own: 1, listenTokens: ["listen"], listenBreaks: true },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.details).toMatchObject({ foreignTokens: ["listen"] });
  });

  it("is a gray setup gap when the listen request never reaches the server", async () => {
    const { check, sent } = await run({
      version: "2026-07-28",
      server: { own: 1, listenUnreachable: true },
    });

    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain(
      "subscriptions/listen did not reach the server (fetch failed)"
    );
    expect(calls(sent)).toHaveLength(0);
  });

  it("passes when the listen stream carries no progress and the call uses its token", async () => {
    const { check, sent } = await run({
      version: "2026-07-28",
      server: { own: 1 },
    });

    expect(verdict(check)).toBe("passed");
    expect(sent.map((entry) => entry.method)).toEqual([
      "server/discover",
      "subscriptions/listen",
      // The listing gives the tool's schema for its Mcp-Param headers.
      "tools/list",
      "tools/call",
    ]);
  });
});

describe("audit-23a and JSON-RPC batches", () => {
  it("passes on the call's own token inside a 2025-03-26 batch", async () => {
    const { check, sent } = await run({
      version: "2025-03-26",
      server: { own: 2, batch: true },
    });

    expect(verdict(check)).toBe("passed");
    expect(check.details).toMatchObject({ progressTokens: [TOKEN, TOKEN] });
    expect(calls(sent)).toHaveLength(1);
    // The answer was in the batch, so no call-back stream is opened.
    expect(sentOf(sent, "GET")).toHaveLength(0);
  });

  it("fails on a foreign token inside a 2025-03-26 batch", async () => {
    const { check } = await run({
      version: "2025-03-26",
      server: { own: 1, others: ["nobody"], batch: true },
    });

    expect(verdict(check)).toBe("failed");
    expect(check.details).toMatchObject({ foreignTokens: ["nobody"] });
  });

  it("does not read a batch on 2025-11-25, which has none", async () => {
    const { check } = await run({
      version: "2025-11-25",
      server: { others: ["nobody"], batch: true },
    });

    expect(verdict(check)).toBe("could-not-run");
  });
});

describe("audit-23a when the call outlasts the deadline", () => {
  const versions = ["2025-03-26", "2025-11-25", "2026-07-28"] as const;

  it.each(versions)(
    "could not run when only the call's own token arrived in time (%s)",
    async (version) => {
      const { check, sent } = await run({
        version,
        server: { own: 1, hang: true },
        checkTimeout: 300,
      });

      expect(verdict(check)).toBe("could-not-run");
      expect(isTimedOutCheck(check)).toBe(true);
      expect(check.details).toMatchObject({ progressTokens: [TOKEN] });
      // A local deadline is not a server handoff to polling.
      expect(sentOf(sent, "GET")).toHaveLength(0);
    }
  );

  it("could not run when the answer is handed to polling past the deadline", async () => {
    const { check, sent } = await run({
      version: "2025-11-25",
      server: { own: 1, pollLater: true },
      checkTimeout: 300,
    });

    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain(
      "asked to be called back after 1000 ms"
    );
    expect(check.details).toMatchObject({ progressTokens: [TOKEN] });
    expect(sentOf(sent, "GET")).toHaveLength(0);
  });

  it.each(versions)(
    "still fails on a foreign token that arrived in time (%s)",
    async (version) => {
      const { check } = await run({
        version,
        server: { own: 1, others: ["nobody"], hang: true },
        checkTimeout: 300,
      });

      expect(verdict(check)).toBe("failed");
      expect(check.details).toMatchObject({ foreignTokens: ["nobody"] });
    }
  );
});

describe("audit-23a on the 2025 wire", () => {
  it("opens a session of its own, calls on it, and ends it; no listen stream", async () => {
    const { sent } = await run({ version: "2025-11-25", server: { own: 1 } });

    expect(sent.map((entry) => entry.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
      "DELETE",
    ]);
    expect(calls(sent)[0]!.sessionId).toBe("session-1");
  });
});

describe("audit-23a metadata", () => {
  it("is side-effecting, so no background run sends it", () => {
    expect(PROTOCOL_CHECK_INTRUSIVENESS[ID]).toBe("side-effecting");
    expect(isBackgroundSafeCheck(checkRef("protocol", ID))).toBe(false);
  });

  it("links the behavior requirements section of each era", () => {
    expect(conformanceCheckSourceUrl(ID, "2025-03-26")).toBe(
      "https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/progress#behavior-requirements"
    );
    expect(conformanceCheckSourceUrl(ID, "2026-07-28")).toBe(
      "https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/progress#behavior-requirements"
    );
  });
});

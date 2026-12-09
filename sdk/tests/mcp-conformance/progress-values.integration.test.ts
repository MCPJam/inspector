/**
 * S304 (`progress-values-increase`): "The `progress` value **MUST** increase
 * with each notification, even if the total is unknown" (2025-03-26
 * basic/utilities/progress.mdx:51, 2025-06-18 and 2025-11-25 :53, 2026-07-28
 * basic/patterns/progress.mdx:62).
 *
 * The whole runner is driven against a scripted server that speaks both wires:
 * a 2025 session (`initialize`, `initialized`, the call, `DELETE`) and the
 * 2026-07-28 `server/discover` plus a stateless call. A `tools/call` that
 * carries a `progressToken` is answered as an event stream: the progress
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

const ID: MCPCheckId = "progress-values-increase";
const TOOL = "hello-progress";
const VERSIONS = [
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;
type Version = (typeof VERSIONS)[number];

interface ServerOptions {
  toolError?: boolean;
  streamEnd?: "reset" | "cut-progress" | "cut-result";
  discoveryFailure?: boolean;
  headerMismatchOnce?: boolean;
  retryFailure?: boolean;
  /** The `progress` values sent for the call's own token, per call, in order. */
  values?: unknown[] | ((call: number) => unknown[]);
  /** Send the notifications with this token instead of the call's own. */
  otherToken?: string;
  /** Answer the call with this JSON-RPC error after the notifications. */
  callError?: { status: number; code: number };
  /** Answer the call with an HTML page at this status (a gateway). */
  callGateway?: number;
  /** Every request answers 401 with no JSON-RPC body (a login wall). */
  loginWall?: boolean;
  /** Leave `tools` out of the advertised capabilities. */
  noTools?: boolean;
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

function progressServer(options: ServerOptions, sent: Sent[]): typeof fetch {
  let calls = 0;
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
    const capabilities = options.noTools ? {} : { tools: {} };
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
        if (options.discoveryFailure) throw new TypeError("fetch failed");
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
      case "tools/call": {
        calls += 1;
        if (options.callGateway) {
          return new Response("<html>Bad gateway</html>", {
            status: options.callGateway,
            headers: { "Content-Type": "text/html" },
          });
        }
        const meta = (message.params?._meta ?? {}) as Record<string, unknown>;
        const token = options.otherToken ?? meta.progressToken;
        const values =
          typeof options.values === "function"
            ? options.values(calls)
            : (options.values ?? []);
        const frames = values.map((progress) => ({
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: { progressToken: token, progress },
        }));
        if (calls === 2 && options.retryFailure)
          throw new TypeError("fetch failed");
        const callError =
          options.headerMismatchOnce && calls === 1
            ? { status: 400, code: -32020 }
            : options.callError;
        const answer = callError
          ? {
              jsonrpc: "2.0",
              id: message.id,
              error: { code: callError.code, message: "Tool failed" },
            }
          : {
              jsonrpc: "2.0",
              id: message.id,
              result: complete({
                content: [{ type: "text", text: "Done" }],
                ...(options.toolError ? { isError: true } : {}),
              }),
            };
        const encode = (frame: unknown) =>
          `event: message\ndata: ${JSON.stringify(frame)}\n\n`;
        const updates = frames.map(encode).join("");
        const headers = { "Content-Type": "text/event-stream" };
        if (options.pollLater) {
          // The stream closes with no answer and asks for a call-back later
          // than the check's deadline allows.
          const body = frames
            .map(
              (frame, index) =>
                `id: ev-${index + 1}\nretry: 1000\n${encode(frame)}`
            )
            .join("");
          return new Response(body, { headers });
        }
        if (options.hang) {
          // The progress arrives, then the tool works past the deadline.
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(updates));
                init?.signal?.addEventListener("abort", () =>
                  controller.error(new DOMException("aborted", "AbortError"))
                );
              },
            }),
            { headers }
          );
        }
        if (options.batch) {
          return new Response(encode([...frames, answer]), {
            status: callError?.status ?? 200,
            headers,
          });
        }
        if (options.streamEnd === "reset") {
          let sent = false;
          return new Response(
            new ReadableStream<Uint8Array>({
              pull(controller) {
                if (sent) {
                  controller.error(new Error("connection reset"));
                  return;
                }
                sent = true;
                controller.enqueue(new TextEncoder().encode(updates));
              },
            }),
            { headers }
          );
        }
        const body =
          options.streamEnd === "cut-progress"
            ? updates
            : updates + encode(answer);
        return new Response(options.streamEnd ? body.trimEnd() : body, {
          status: callError?.status ?? 200,
          headers,
        });
      }
      default:
        return json({ error: { code: -32601, message: "Method not found" } });
    }
  };
}

async function run(options: {
  version: Version;
  server?: ServerOptions;
  /** The check's own tool; `null` picks none. */
  progressProbe?: {
    toolName: string;
    arguments?: Record<string, unknown>;
  } | null;
  /** The output-schema check's tools, which this check must not use. */
  toolCalls?: Array<{ toolName: string; arguments?: Record<string, unknown> }>;
  checkTimeout?: number;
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
    ...(options.toolCalls
      ? { fixtures: { toolCalls: options.toolCalls } }
      : {}),
    fetchFn: progressServer(options.server ?? {}, sent),
    __suppressTelemetry: true,
  }).run();
  const check = result.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`no result for ${ID}`);
  return { check, sent };
}

const calls = (sent: Sent[]) =>
  sent.filter((entry) => entry.method === "tools/call");

describe.each(VERSIONS)("S304 progress values increase (%s)", (version) => {
  it("P1: passes when the values rise, and sends the call's own token", async () => {
    const { check, sent } = await run({
      version,
      server: { values: [1, 2, 3] },
    });

    expect(verdict(check)).toBe("passed");
    expect(check.details).toMatchObject({
      probedTool: TOOL,
      progressToken: "mcpjam-progress-1",
      progressValues: [1, 2, 3],
    });
    const [call] = calls(sent);
    expect(calls(sent)).toHaveLength(1);
    const meta = call!.params?._meta as Record<string, unknown>;
    expect(meta.progressToken).toBe("mcpjam-progress-1");
    if (version === "2026-07-28") {
      // The token rides next to the request envelope, which stays whole.
      expect(meta["io.modelcontextprotocol/protocolVersion"]).toBe(
        "2026-07-28"
      );
    }
  });

  it("F1: fails when the server repeats a value", async () => {
    const { check } = await run({ version, server: { values: [1, 1, 1] } });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain(
      'MCPJam called hello-progress with progressToken "mcpjam-progress-1". The server sent progress 1, 1, 1: 1 after 1 does not increase.'
    );
  });

  it("S1: is not applicable with fewer than two progress notifications", async () => {
    const { check } = await run({ version, server: { values: [1] } });

    expect(verdict(check)).toBe("not-applicable");
    expect(check.error?.message).toContain(
      "hello-progress brought 1 progress notification for its token."
    );
  });

  it("could not run with no tool picked, asks for one, and calls nothing", async () => {
    const { check, sent } = await run({ version, progressProbe: null });

    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("No progressProbe was given");
    expect(check.details).toMatchObject({ missingInput: "progressProbe" });
    expect(calls(sent)).toHaveLength(0);
  });

  it("does not borrow the output-schema check's tool calls", async () => {
    const { check, sent } = await run({
      version,
      progressProbe: null,
      toolCalls: [{ toolName: TOOL }],
    });

    expect(verdict(check)).toBe("could-not-run");
    expect(calls(sent)).toHaveLength(0);
  });

  it("W1: could not run behind a login wall", async () => {
    const { check } = await run({ version, server: { loginWall: true } });

    expect(verdict(check)).toBe("could-not-run");
  });
});

describe("S304 on 2025-11-25 and 2026-07-28", () => {
  const both = ["2025-11-25", "2026-07-28"] as const;

  it.each(both)("fails when a value goes down (%s)", async (version) => {
    const { check } = await run({ version, server: { values: [3, 2] } });

    expect(verdict(check)).toBe("failed");
    expect(check.error?.message).toContain("2 after 3 does not increase");
  });

  it.each(both)("passes rising floating point values (%s)", async (version) => {
    const { check } = await run({
      version,
      server: { values: [0.25, 0.5, 1] },
    });

    expect(verdict(check)).toBe("passed");
  });

  it.each(both)(
    "leaves out values that are not numbers (%s)",
    async (version) => {
      // wire-schema-valid grades the shape; this check grades the order.
      const { check } = await run({ version, server: { values: [1, "2", 3] } });

      expect(verdict(check)).toBe("passed");
      expect(check.details).toMatchObject({ progressValues: [1, 3] });
    }
  );

  it.each(both)(
    "ignores notifications for another token (%s)",
    async (version) => {
      const { check } = await run({
        version,
        server: { values: [3, 2, 1], otherToken: "someone-else" },
      });

      expect(verdict(check)).toBe("not-applicable");
    }
  );

  it.each(both)(
    "calls the picked tool once, with its arguments (%s)",
    async (version) => {
      const { check, sent } = await run({
        version,
        server: { values: [5, 7] },
        progressProbe: { toolName: TOOL, arguments: { steps: 2 } },
      });

      expect(verdict(check)).toBe("passed");
      expect(calls(sent)).toHaveLength(1);
      expect(calls(sent)[0]!.params?.arguments).toEqual({ steps: 2 });
    }
  );

  it.each(both)(
    "grades the values even when the call ends in an error (%s)",
    async (version) => {
      const { check } = await run({
        version,
        server: { values: [2, 1], callError: { status: 200, code: -32603 } },
      });

      expect(verdict(check)).toBe("failed");
    }
  );

  it.each(both)(
    "could not run when the call fails before two values (%s)",
    async (version) => {
      const { check } = await run({
        version,
        server: { values: [1], callError: { status: 200, code: -32603 } },
      });

      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain(
        "tools/call hello-progress was refused with HTTP 200 and -32603"
      );
    }
  );

  it.each(both)(
    "reports a tool error before two updates as could not run (%s)",
    async (version) => {
      const { check } = await run({
        version,
        server: { values: [1], toolError: true },
      });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.details).toMatchObject({ toolError: true });
    }
  );

  it.each(both)(
    "keeps a decrease even when the tool reports an error (%s)",
    async (version) => {
      const { check } = await run({
        version,
        server: { values: [3, 2], toolError: true },
      });
      expect(verdict(check)).toBe("failed");
    }
  );

  it.each(both)(
    "keeps completed progress updates before a reset (%s)",
    async (version) => {
      const { check } = await run({
        version,
        server: { values: [3, 2], streamEnd: "reset" },
      });
      expect(verdict(check)).toBe("failed");
      expect(check.details).toMatchObject({ progressValues: [3, 2] });
    }
  );

  it.each(both)(
    "ignores an unterminated progress event (%s)",
    async (version) => {
      const { check } = await run({
        version,
        server: { values: [3, 2], streamEnd: "cut-progress" },
      });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.details).toMatchObject({ progressValues: [3] });
    }
  );

  it.each(both)("ignores an unterminated tool result (%s)", async (version) => {
    const { check } = await run({
      version,
      server: { values: [1], streamEnd: "cut-result" },
    });
    expect(verdict(check)).toBe("could-not-run");
  });

  it.each(both)(
    "could not run when a gateway answers the call (%s)",
    async (version) => {
      const { check } = await run({ version, server: { callGateway: 502 } });

      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain(
        "something in front of the server"
      );
    }
  );

  it.each(both)(
    "is not applicable without the tools capability, and calls nothing (%s)",
    async (version) => {
      const { check, sent } = await run({
        version,
        server: { values: [1, 2], noTools: true },
      });

      expect(verdict(check)).toBe("not-applicable");
      expect(calls(sent)).toHaveLength(0);
    }
  );
});

describe("S304 on the 2026 wire", () => {
  const version = "2026-07-28";

  it("cannot run when discovery fails before the call", async () => {
    const { check, sent } = await run({
      version,
      server: { discoveryFailure: true },
    });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("server/discover");
    expect(calls(sent)).toHaveLength(0);
  });

  it.each([false, true])(
    "keeps a decrease across a retry (retry fails: %s)",
    async (retryFailure) => {
      const { check, sent } = await run({
        version,
        server: {
          headerMismatchOnce: true,
          retryFailure,
          values: (call) => (call === 1 ? [3, 2] : [1, 2]),
        },
      });
      expect(calls(sent)).toHaveLength(2);
      expect(verdict(check)).toBe("failed");
      expect(check.details).toMatchObject({ progressValues: [3, 2] });
    }
  );

  it("compares progress only within each attempt", async () => {
    const { check } = await run({
      version,
      server: {
        headerMismatchOnce: true,
        values: (call) => (call === 1 ? [3, 4] : [1, 2]),
      },
    });
    expect(verdict(check)).toBe("passed");
  });

  it("still grades the retry after an increasing first attempt", async () => {
    const { check } = await run({
      version,
      server: {
        headerMismatchOnce: true,
        values: (call) => (call === 1 ? [1, 2] : [3, 2]),
      },
    });
    expect(verdict(check)).toBe("failed");
  });
});

describe("S304 and JSON-RPC batches", () => {
  it("passes rising values inside a 2025-03-26 batch", async () => {
    const { check, sent } = await run({
      version: "2025-03-26",
      server: { values: [1, 2, 3], batch: true },
    });

    expect(verdict(check)).toBe("passed");
    expect(check.details).toMatchObject({ progressValues: [1, 2, 3] });
    // The answer was in the batch, so no call-back stream is opened.
    expect(sent.filter((entry) => entry.method === "GET")).toHaveLength(0);
  });

  it("fails a repeated value inside a 2025-03-26 batch", async () => {
    const { check } = await run({
      version: "2025-03-26",
      server: { values: [1, 1], batch: true },
    });

    expect(verdict(check)).toBe("failed");
  });

  it("does not read a batch on 2025-11-25, which has none", async () => {
    const { check } = await run({
      version: "2025-11-25",
      server: { values: [1, 1], batch: true },
    });

    expect(verdict(check)).toBe("could-not-run");
  });
});

describe("S304 when the call outlasts the deadline", () => {
  const versions = ["2025-03-26", "2025-11-25", "2026-07-28"] as const;

  it.each(versions)(
    "could not run when only rising values arrived in time (%s)",
    async (version) => {
      const { check, sent } = await run({
        version,
        server: { values: [1, 2], hang: true },
        checkTimeout: 300,
      });

      expect(verdict(check)).toBe("could-not-run");
      expect(isTimedOutCheck(check)).toBe(true);
      expect(check.details).toMatchObject({ progressValues: [1, 2] });
      // A local deadline is not a server handoff to polling.
      expect(sent.filter((entry) => entry.method === "GET")).toHaveLength(0);
    }
  );

  it("could not run when the answer is handed to polling past the deadline", async () => {
    const { check, sent } = await run({
      version: "2025-11-25",
      server: { values: [1, 2], pollLater: true },
      checkTimeout: 300,
    });

    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain(
      "asked to be called back after 1000 ms"
    );
    expect(check.details).toMatchObject({ progressValues: [1, 2] });
    expect(sent.filter((entry) => entry.method === "GET")).toHaveLength(0);
  });

  it.each(versions)(
    "still fails a repeated value that arrived in time (%s)",
    async (version) => {
      const { check } = await run({
        version,
        server: { values: [1, 1], hang: true },
        checkTimeout: 300,
      });

      expect(verdict(check)).toBe("failed");
    }
  );
});

describe("S304 on the 2025 wire", () => {
  it("opens a session of its own, calls on it, and ends it", async () => {
    const { sent } = await run({
      version: "2025-11-25",
      server: { values: [1, 2] },
    });

    expect(sent.map((entry) => entry.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/call",
      "DELETE",
    ]);
    expect(calls(sent)[0]!.sessionId).toBe("session-1");
  });
});

describe("S304 metadata", () => {
  it("is side-effecting, so no background run sends it", () => {
    expect(PROTOCOL_CHECK_INTRUSIVENESS[ID]).toBe("side-effecting");
    expect(isBackgroundSafeCheck(checkRef("protocol", ID))).toBe(false);
  });

  it("links the progress flow section of each era", () => {
    // Every 2025 revision links the 2025-11-25 page, as the other checks do.
    expect(conformanceCheckSourceUrl(ID, "2025-06-18")).toBe(
      "https://modelcontextprotocol.io/specification/2025-11-25/basic/utilities/progress#progress-flow"
    );
    expect(conformanceCheckSourceUrl(ID, "2026-07-28")).toBe(
      "https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/progress#progress-flow"
    );
  });
});

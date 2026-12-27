/**
 * S231 (`error-response-echoes-request-id`) against real listeners: "Error
 * responses MUST include the same ID as the request they correspond to
 * (except in error cases where the ID could not be read due to a malformed
 * request)" (basic/index.mdx, every revision).
 *
 * The request is the unknown-method probe `protocol-invalid-method-error`
 * also grades, sent with `id: 99`. It is well formed, so the server could
 * read the id and the error must carry it back.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";

const CHECK = "error-response-echoes-request-id";
const INVALID_METHOD_CHECK = "protocol-invalid-method-error";
const UNKNOWN_METHOD = "nonexistent/method_that_does_not_exist";
const VERSIONS = ["2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"];

type Version = (typeof VERSIONS)[number];

interface Fixture {
  url: string;
  /** Methods the server was sent, in order. */
  methods: string[];
  close: () => Promise<void>;
}

/** How the server answers the unknown method. */
interface UnknownAnswer {
  /** The id it writes back: the request's, or a fixed value, or none. */
  id?: { echo: true } | { value: unknown } | { omit: true };
  /**
   * An error (default), a result, an HTTP status with no body at all, or no
   * answer (the request hangs until the client gives up).
   */
  kind?: "error" | "result" | "bare" | "hang";
  status?: number;
  /** Frame the answer as one SSE event instead of a JSON body. */
  sse?: boolean;
  /** Send an error member with no code (a malformed error). */
  malformedError?: boolean;
  /** Send this JSON body as it is, with no `jsonrpc` added (a gateway). */
  rawBody?: unknown;
}

async function serve(version: Version, answer: UnknownAnswer = {}) {
  const methods: string[] = [];
  const modern = version === "2026-07-28";
  const server = http.createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => {
      text += chunk;
    });
    req.on("end", () => {
      if (req.method === "DELETE") {
        res.writeHead(200).end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      const message = JSON.parse(text) as { id?: unknown; method: string };
      methods.push(message.method);
      if (message.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const reply = (
        status: number,
        payload: Record<string, unknown>,
        sse = false
      ) => {
        const body = JSON.stringify({ jsonrpc: "2.0", ...payload });
        if (sse) {
          res.writeHead(status, { "content-type": "text/event-stream" });
          res.end(`event: message\ndata: ${body}\n\n`);
          return;
        }
        res.writeHead(status, {
          "content-type": "application/json",
          ...(modern ? {} : { "mcp-session-id": "s231" }),
        });
        res.end(body);
      };
      const identity = {
        capabilities: {},
        serverInfo: { name: "s231-fixture", version: "1.0.0" },
      };
      if (modern && message.method === "server/discover") {
        return reply(200, {
          id: message.id,
          result: {
            resultType: "complete",
            supportedVersions: ["2026-07-28"],
            ...identity,
          },
        });
      }
      if (!modern && message.method === "initialize") {
        return reply(200, {
          id: message.id,
          result: { protocolVersion: version, ...identity },
        });
      }

      const status = answer.status ?? (modern ? 404 : 200);
      if (answer.kind === "hang") return;
      if (answer.kind === "bare") {
        res.writeHead(status).end();
        return;
      }
      if (answer.rawBody !== undefined) {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(answer.rawBody));
        return;
      }
      const idPart =
        answer.id && "omit" in answer.id
          ? {}
          : {
              id:
                answer.id && "value" in answer.id
                  ? answer.id.value
                  : message.id,
            };
      const outcome =
        answer.kind === "result"
          ? { result: modern ? { resultType: "complete" } : {} }
          : {
              error: answer.malformedError
                ? { message: "nope" }
                : {
                    code: -32601,
                    message: `Method not found: ${message.method}`,
                  },
            };
      reply(status, { ...idPart, ...outcome }, answer.sse);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const fixture: Fixture = {
    url: `http://127.0.0.1:${address.port}/mcp`,
    methods,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
  opened.push(fixture);
  return fixture;
}

const opened: Fixture[] = [];

afterEach(async () => {
  for (const fixture of opened.splice(0)) await fixture.close();
});

async function run(
  fixture: Fixture,
  protocolVersion: Version,
  checkIds: string[] = [CHECK],
  checkTimeout = 3_000
) {
  const result = await new MCPConformanceTest({
    serverUrl: fixture.url,
    protocolVersion,
    checkIds,
    readinessIds: [],
    checkTimeout,
    __suppressTelemetry: true,
  } as never).run();
  const byId = (id: string) => {
    const check = result.checks.find((entry) => entry.id === id);
    if (!check) throw new Error(`no result for ${id}`);
    return check;
  };
  return { check: byId(CHECK), byId };
}

describe.each(VERSIONS)("%s", (version) => {
  it("passes when the error carries the request's id", async () => {
    const { check } = await run(await serve(version), version);
    expect(check.status).toBe("passed");
    expect(check.details).toMatchObject({ sentId: 99, errorId: 99 });
  });

  it("fails when the error carries id null for a readable request", async () => {
    const fixture = await serve(version, { id: { value: null } });
    const { check } = await run(fixture, version);
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("carries null instead of id 99");
    expect(check.details).toMatchObject({ sentId: 99, errorId: null });
  });

  it("is not applicable when the unknown method gets a result", async () => {
    const fixture = await serve(version, { kind: "result" });
    const { check } = await run(fixture, version);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("not-applicable");
  });

  it("could not run when something in front of the server answers 401", async () => {
    const fixture = await serve(version, { kind: "bare", status: 401 });
    const { check } = await run(fixture, version);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
  });

  it("could not run on a 401 whose body is a non-JSON-RPC error", async () => {
    const fixture = await serve(version, {
      status: 401,
      rawBody: { error: "invalid_token" },
    });
    const { check } = await run(fixture, version);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
  });

  it("could not run on a gateway 404 with an error key and no jsonrpc", async () => {
    const fixture = await serve(version, {
      status: 404,
      rawBody: { error: "Not found" },
    });
    const { check } = await run(fixture, version);
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
  });
});

describe("other ids", () => {
  it("fails when the error has no id at all", async () => {
    const fixture = await serve("2026-07-28", { id: { omit: true } });
    const { check } = await run(fixture, "2026-07-28");
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("carries no id instead of id 99");
  });

  it("fails when the error carries another id", async () => {
    const fixture = await serve("2025-11-25", { id: { value: 100 } });
    const { check } = await run(fixture, "2025-11-25");
    expect(check.status).toBe("failed");
    expect(check.details).toMatchObject({ errorId: 100 });
  });

  it("fails when the error carries the id as a string", async () => {
    const fixture = await serve("2026-07-28", { id: { value: "99" } });
    const { check } = await run(fixture, "2026-07-28");
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain('carries "99" instead of id 99');
  });
});

describe("no answer", () => {
  it("could not run when the unknown method times out", async () => {
    const fixture = await serve("2025-11-25", { kind: "hang" });
    const { check, byId } = await run(
      fixture,
      "2025-11-25",
      [CHECK, INVALID_METHOD_CHECK],
      500
    );
    expect(check.status).toBe("skipped");
    expect(check.skipReason).toBe("could-not-run");
    expect(check.details).toMatchObject({ timeoutMs: 500 });
    // Check 11 keeps its own verdict for a request that threw.
    expect(byId(INVALID_METHOD_CHECK).status).toBe("failed");
  });
});

describe("framing", () => {
  it("reads the error out of an SSE answer", async () => {
    const pass = await serve("2025-11-25", { sse: true });
    expect((await run(pass, "2025-11-25")).check.status).toBe("passed");

    const fail = await serve("2025-11-25", { sse: true, id: { value: null } });
    expect((await run(fail, "2025-11-25")).check.status).toBe("failed");
  });

  it("passes an error that echoes id 99 without jsonrpc: only the server knows that id", async () => {
    const fixture = await serve("2025-11-25", {
      rawBody: { id: 99, error: { code: -32601, message: "nope" } },
    });
    const { check } = await run(fixture, "2025-11-25");
    expect(check.status).toBe("passed");
  });

  it("grades the id of a malformed error too", async () => {
    const fixture = await serve("2026-07-28", { malformedError: true });
    const { check, byId } = await run(fixture, "2026-07-28", [
      CHECK,
      INVALID_METHOD_CHECK,
    ]);
    expect(check.status).toBe("passed");
    // The malformed error is the other check's failure, not this one's.
    expect(byId(INVALID_METHOD_CHECK).status).toBe("failed");
  });

  it("sends the unknown method once when both checks run", async () => {
    const fixture = await serve("2025-11-25");
    const { check, byId } = await run(fixture, "2025-11-25", [
      CHECK,
      INVALID_METHOD_CHECK,
    ]);
    expect(check.status).toBe("passed");
    expect(byId(INVALID_METHOD_CHECK).status).toBe("passed");
    expect(
      fixture.methods.filter((method) => method === UNKNOWN_METHOD)
    ).toHaveLength(1);
  });
});

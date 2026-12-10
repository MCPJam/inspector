/**
 * S048 (`modern-missing-version-header-rejected`): a server that does not
 * support clients older than 2025-06-18 must refuse a request with no
 * `MCP-Protocol-Version` header.
 *
 * 2026-07-28 basic/transports/streamable-http.mdx, Protocol Version Header:
 * "A server that does not support such clients **MUST** reject a request
 * without the header per Server Validation", which requires HTTP 400 and
 * JSON-RPC `-32020` (`HeaderMismatch`). The same paragraph lets a server that
 * still supports older clients treat the request as `2025-03-26`, so serving
 * it, or answering it another way while `server/discover` lists such a
 * version, is not applicable rather than a failure.
 */

import { describe, expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
  type MCPConformanceConfig,
} from "../../src/mcp-conformance/index.js";
import {
  modernHeaders,
  modernRequestBody,
} from "../../src/mcp-conformance/raw-http.js";

const ID: MCPCheckId = "modern-missing-version-header-rejected";
const MODERN = "2026-07-28";
const PROBE_ID = 7260;

interface SentRequest {
  /** Header names as sent, lower-cased by `Headers`. */
  headers: Record<string, string>;
  /** The raw body text, so a batch or a second message would show. */
  rawBody: string;
}

interface FakeServerOptions {
  /** How the server answers a request with no MCP-Protocol-Version header. */
  missing?:
    | "reject"
    | "status200"
    | "code32600"
    | "serve"
    | "bare400"
    | "gateway502"
    | "hang"
    | "unreachable"
    | "cutOff";
  /** Every request answers this status with a JSON body (a login wall). */
  status?: number;
  /** `supportedVersions` in the server/discover result. */
  supportedVersions?: unknown;
  /** How a normal server/discover (with the header) is answered. */
  discover?: "ok" | "error500" | "noVersions" | "emptyVersions";
  protocolVersion?: string;
  customHeaders?: Record<string, string>;
  /** What the run picks. Defaults to only this check and no advice. */
  select?: Pick<
    MCPConformanceConfig,
    "checkIds" | "categories" | "readinessIds"
  >;
}

const verdict = (check: MCPCheckResult) =>
  check.status === "skipped" ? check.skipReason : check.status;

const json = (status: number, payload: unknown) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });

async function run(options: FakeServerOptions = {}): Promise<{
  check: MCPCheckResult;
  sent: SentRequest[];
}> {
  const sent: SentRequest[] = [];
  const missing = options.missing ?? "reject";
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.protocolVersion ?? MODERN,
    ...(options.select ?? { checkIds: [ID], readinessIds: [] }),
    checkTimeout: options.missing === "hang" ? 300 : 5_000,
    ...(options.customHeaders ? { customHeaders: options.customHeaders } : {}),
    fetchFn: async (_input, init) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const rawBody = typeof init?.body === "string" ? init.body : "";
      sent.push({ headers, rawBody });
      if (options.status) {
        return json(options.status, { error: "unauthorized" });
      }
      const body = rawBody ? JSON.parse(rawBody) : {};
      const discover = {
        jsonrpc: "2.0",
        id: body.id,
        result: {
          resultType: "complete",
          supportedVersions: options.supportedVersions ?? [MODERN],
          capabilities: {},
          ttlMs: 0,
          cacheScope: "public",
        },
      };
      if (headers["mcp-protocol-version"] !== undefined) {
        if (options.discover === "error500") {
          return json(500, {
            jsonrpc: "2.0",
            id: body.id,
            error: { code: -32603, message: "Internal error" },
          });
        }
        if (options.discover === "emptyVersions") {
          return json(200, {
            ...discover,
            result: { ...discover.result, supportedVersions: [] },
          });
        }
        if (options.discover === "noVersions") {
          const { supportedVersions: _dropped, ...rest } = discover.result;
          return json(200, { ...discover, result: rest });
        }
        return json(200, discover);
      }
      const refusal = (code: number) => ({
        jsonrpc: "2.0",
        id: body.id,
        error: { code, message: "Missing MCP-Protocol-Version header" },
      });
      switch (missing) {
        case "hang":
          return await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(
                new DOMException("The operation was aborted.", "AbortError")
              )
            );
          });
        case "unreachable":
          throw new TypeError("fetch failed");
        case "cutOff":
          // HTTP 400 headers arrive, then the body read fails.
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new Error("connection reset"));
              },
            }),
            { status: 400, headers: { "Content-Type": "application/json" } }
          );
        case "reject":
          return json(400, refusal(-32020));
        case "status200":
          return json(200, refusal(-32020));
        case "code32600":
          return json(400, refusal(-32600));
        case "serve":
          return json(200, discover);
        case "bare400":
          return new Response(null, { status: 400 });
        case "gateway502":
          return new Response("<html><body>502 Bad Gateway</body></html>", {
            status: 502,
            headers: { "Content-Type": "text/html" },
          });
      }
    },
  }).run();
  const check = result.checks.find((entry) => entry.id === ID);
  if (!check) throw new Error(`${ID} missing from results`);
  return { check, sent };
}

/** The check's own probe: the request that left the header out. */
function probeOf(sent: SentRequest[]): SentRequest {
  const probes = sent.filter(
    (request) => JSON.parse(request.rawBody || "{}").id === PROBE_ID
  );
  expect(probes).toHaveLength(1);
  return probes[0]!;
}

describe("S048 missing MCP-Protocol-Version header rejected", () => {
  it("P1: passes on HTTP 400 with -32020", async () => {
    const { check } = await run({ missing: "reject" });
    expect([check.status, check.error?.message]).toEqual(["passed", undefined]);
    expect(check.details).toMatchObject({
      httpStatus: 400,
      jsonRpcCode: -32020,
    });
  });

  it("F1: fails on -32020 with HTTP 200", async () => {
    const { check } = await run({ missing: "status200" });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("expected HTTP 400, got HTTP 200");
  });

  it("F2: fails on HTTP 400 with -32600", async () => {
    const { check } = await run({ missing: "code32600" });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain(
      "expected in-band JSON-RPC code -32020, got -32600"
    );
  });

  it("fails a bare 400: the server refused but sent no error object", async () => {
    const { check } = await run({ missing: "bare400" });
    expect(check.status).toBe("failed");
    expect(check.error?.message).toContain("in-band JSON-RPC error");
  });

  it("runs for the retired header advice even when categories leave protocol out", async () => {
    const { check } = await run({
      select: {
        categories: ["tools"],
        readinessIds: ["readiness-protocol-version-header-required"],
      },
    });
    expect(verdict(check)).toBe("passed");
  });

  it("S1: is not applicable when the server serves the request", async () => {
    const { check } = await run({ missing: "serve" });
    expect(verdict(check)).toBe("not-applicable");
    expect(check.details).toMatchObject({ httpStatus: 200 });
  });

  it.each(["status200", "code32600", "bare400"] as const)(
    "is not applicable on a %s refusal when server/discover lists a version older than 2025-06-18",
    async (missing) => {
      const { check } = await run({
        missing,
        supportedVersions: [MODERN, "2025-03-26"],
      });
      expect(verdict(check)).toBe("not-applicable");
      expect(check.details?.supportedVersions).toEqual([MODERN, "2025-03-26"]);
    }
  );

  it("still passes a right refusal when older versions are listed", async () => {
    const { check } = await run({
      missing: "reject",
      supportedVersions: [MODERN, "2025-03-26"],
    });
    expect(check.status).toBe("passed");
  });

  it.each([
    [[MODERN, "2025-06-18", "2025-11-25"]],
    [[MODERN, "not-a-date", 20250326]],
  ])(
    "still fails when no listed version is older than 2025-06-18: %j",
    async (supportedVersions) => {
      const { check } = await run({ missing: "code32600", supportedVersions });
      expect(check.status).toBe("failed");
    }
  );

  it.each(["error500", "noVersions", "emptyVersions"] as const)(
    "could not run on a wrong refusal when server/discover is %s",
    async (discover) => {
      const { check } = await run({ missing: "code32600", discover });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toContain(
        "did not list its supported versions"
      );
      expect(check.details).toMatchObject({
        httpStatus: 400,
        jsonRpcCode: -32600,
      });
    }
  );

  it("still passes a right refusal when server/discover cannot be read", async () => {
    const { check } = await run({ missing: "reject", discover: "error500" });
    expect(check.status).toBe("passed");
  });

  it.each(["hang", "unreachable"] as const)(
    "could not run when the probe gets no answer (%s)",
    async (missing) => {
      const { check } = await run({ missing });
      expect(verdict(check)).toBe("could-not-run");
      expect(check.error?.message).toMatch(
        missing === "hang" ? /did not answer within/ : /could not be reached/
      );
    }
  );

  it("could not run when the refusal body is cut off before its error", async () => {
    const { check } = await run({ missing: "cutOff" });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("could not be read in full");
    expect(check.details).toMatchObject({ httpStatus: 400 });
  });

  it("W1: could not run when the server answers 401", async () => {
    const { check } = await run({ status: 401 });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.details?.httpStatus).toBe(401);
  });

  it("could not run when something in front of the server answers", async () => {
    const { check } = await run({ missing: "gateway502" });
    expect(verdict(check)).toBe("could-not-run");
    expect(check.error?.message).toContain("HTTP 502");
  });

  it.each(["2025-11-25", "2025-06-18", "2025-03-26"])(
    "is not applicable on %s and sends nothing for it",
    async (protocolVersion) => {
      const { check, sent } = await run({ protocolVersion });
      expect(verdict(check)).toBe("not-applicable");
      expect(
        sent.filter((request) => request.rawBody.includes(`"id":${PROBE_ID}`))
      ).toEqual([]);
    }
  );

  it("never sends the header, even when the operator sets it as a custom header", async () => {
    const { check, sent } = await run({
      customHeaders: { "mcp-protocol-version": MODERN, "X-Team": "qa" },
    });
    expect(check.status).toBe("passed");
    const probe = probeOf(sent);
    expect(probe.headers["mcp-protocol-version"]).toBeUndefined();
    expect(probe.headers["x-team"]).toBe("qa");
  });

  it("sends the normal client request with only the header left out", async () => {
    const { sent } = await run();
    const probe = probeOf(sent);
    const expectedHeaders = Object.fromEntries(
      Object.entries(
        modernHeaders({ protocolVersion: MODERN, method: "server/discover" })
      )
        .map(([name, value]) => [name.toLowerCase(), value])
        .filter(([name]) => name !== "mcp-protocol-version")
    );
    expect(probe.headers).toEqual(expectedHeaders);
    expect(JSON.parse(probe.rawBody)).toEqual(
      modernRequestBody({
        id: PROBE_ID,
        method: "server/discover",
        protocolVersion: MODERN,
      })
    );
  });
});

/**
 * The client rules the probe keeps (rubric S048, "Raw probe? Yes"). One test
 * per rule, read off the request the check actually sent.
 */
describe("S048 probe follows the client rules", () => {
  async function probe() {
    const { sent } = await run({ missing: "code32600" });
    return { probe: probeOf(sent), sent };
  }

  it("C022: the request id is a string or an integer", async () => {
    const { probe: request } = await probe();
    const { id } = JSON.parse(request.rawBody);
    expect(typeof id === "string" || Number.isInteger(id)).toBe(true);
  });

  it("C029: the POST carries exactly one JSON-RPC message, not a batch", async () => {
    const { probe: request } = await probe();
    const body = JSON.parse(request.rawBody);
    expect(Array.isArray(body)).toBe(false);
    expect(body).toMatchObject({ jsonrpc: "2.0", method: "server/discover" });
  });

  it("C033: it carries Mcp-Method; only MCP-Protocol-Version is left out, and no Mcp-Name is needed", async () => {
    const { probe: request } = await probe();
    const body = JSON.parse(request.rawBody);
    expect(request.headers["mcp-method"]).toBe(body.method);
    // The one change on purpose.
    expect(request.headers["mcp-protocol-version"]).toBeUndefined();
    // server/discover names no tool, prompt or resource.
    expect(body.params?.name).toBeUndefined();
    expect(body.params?.uri).toBeUndefined();
  });

  it("C048: any Mcp-Name sent is decodable, visible ASCII", async () => {
    const { sent } = await probe();
    for (const request of sent) {
      const name = request.headers["mcp-name"];
      if (name !== undefined) expect(name).toMatch(/^[\x21-\x7e]+$/);
    }
    // The probe names no target, so it sends none.
    expect(probeOf(sent).headers["mcp-name"]).toBeUndefined();
  });

  it("C064: the request id is not null", async () => {
    const { probe: request } = await probe();
    expect(JSON.parse(request.rawBody).id).not.toBeNull();
  });

  it("C065: no request id repeats in the run", async () => {
    const { sent } = await probe();
    const ids = sent
      .map((request) => JSON.parse(request.rawBody || "{}").id)
      .filter((id) => id !== undefined);
    expect(ids).toContain(PROBE_ID);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("C066: it does not declare the deprecated roots capability", async () => {
    const { probe: request } = await probe();
    const capabilities = JSON.parse(request.rawBody).params._meta[
      "io.modelcontextprotocol/clientCapabilities"
    ];
    expect(capabilities).toBeDefined();
    expect(capabilities).not.toHaveProperty("roots");
  });

  it("C067: it does not declare the deprecated sampling capability", async () => {
    const { probe: request } = await probe();
    const capabilities = JSON.parse(request.rawBody).params._meta[
      "io.modelcontextprotocol/clientCapabilities"
    ];
    expect(capabilities).toBeDefined();
    expect(capabilities).not.toHaveProperty("sampling");
  });
});

/**
 * A fake 2026-07-28 server for the checks that send a request with required
 * `_meta` fields left out (S232, S235, S236, S237), and the tests every one of
 * those checks shares: the request it sends, and the client rules it follows.
 */

import { expect, it } from "vitest";
import {
  MCPConformanceTest,
  type MCPCheckId,
  type MCPCheckResult,
  type MCPConformanceConfig,
} from "../../src/mcp-conformance/index.js";
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  modernHeaders,
  modernRequestBody,
} from "../../src/mcp-conformance/raw-http.js";
import type { MissingMetaPart } from "../../src/mcp-conformance/checks/missing-meta-probe.js";

export const MODERN = "2026-07-28";

export interface SentRequest {
  /** The URL the request went to. */
  url: string;
  /** The HTTP method. */
  httpMethod: string;
  /** Header names as sent, lower-cased by `Headers`. */
  headers: Record<string, string>;
  /** The raw body text, so a batch or a second message would show. */
  rawBody: string;
}

/** How the server answers a request that lacks a required `_meta` field. */
export type MissingAnswer =
  | "reject"
  | "status200"
  | "code32600"
  | "code32020"
  | "serve"
  | "bare400"
  | "gateway502"
  | "hang"
  | "unreachable"
  | "cutOff";

export interface FakeServerOptions {
  missing?: MissingAnswer;
  /** Every request answers this status with a JSON body (a login wall). */
  status?: number;
  /** tools/list answers -32601 before `_meta` is looked at (a server with no tools). */
  noTools?: boolean;
  protocolVersion?: string;
  /** Leave `__newChecks` out, as a host does while the flag is off. */
  flagOff?: boolean;
  /** What the run picks. Defaults to only this check and no advice. */
  select?: Pick<
    MCPConformanceConfig,
    "checkIds" | "categories" | "readinessIds"
  >;
}

export const verdict = (check: MCPCheckResult | undefined) =>
  check?.status === "skipped" ? check.skipReason : check?.status;

const json = (status: number, payload: unknown) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether the body carries both required `_meta` fields. */
function complete(body: Record<string, unknown>): boolean {
  const params = isRecord(body.params) ? body.params : {};
  const meta = isRecord(params._meta) ? params._meta : {};
  return (
    typeof meta[PROTOCOL_VERSION_META_KEY] === "string" &&
    isRecord(meta[CLIENT_CAPABILITIES_META_KEY])
  );
}

export async function runAgainstFakeServer(
  id: MCPCheckId,
  options: FakeServerOptions = {}
): Promise<{ check: MCPCheckResult | undefined; sent: SentRequest[] }> {
  const sent: SentRequest[] = [];
  const missing = options.missing ?? "reject";
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: options.protocolVersion ?? MODERN,
    ...(options.select ?? { checkIds: [id], readinessIds: [] }),
    ...(options.flagOff ? {} : { __newChecks: true }),
    checkTimeout: missing === "hang" ? 300 : 5_000,
    fetchFn: async (input, init) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const rawBody = typeof init?.body === "string" ? init.body : "";
      sent.push({
        url: String(input),
        httpMethod: init?.method ?? "GET",
        headers,
        rawBody,
      });
      if (options.status) {
        return json(options.status, { error: "unauthorized" });
      }
      const body = rawBody ? JSON.parse(rawBody) : {};
      const served = {
        jsonrpc: "2.0",
        id: body.id,
        result:
          body.method === "server/discover"
            ? {
                resultType: "complete",
                supportedVersions: [MODERN],
                capabilities: options.noTools ? {} : { tools: {} },
                ttlMs: 0,
                cacheScope: "public",
              }
            : {
                resultType: "complete",
                tools: [],
                ttlMs: 0,
                cacheScope: "public",
              },
      };
      const refusal = (code: number, message: string) => ({
        jsonrpc: "2.0",
        id: body.id,
        error: { code, message },
      });
      if (options.noTools && body.method === "tools/list") {
        return json(404, refusal(-32601, "Method not found: tools/list"));
      }
      if (complete(body)) return json(200, served);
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
          return json(400, refusal(-32602, "_meta lacks a required field"));
        case "status200":
          return json(200, refusal(-32602, "_meta lacks a required field"));
        case "code32600":
          return json(400, refusal(-32600, "Invalid request"));
        case "code32020":
          return json(400, refusal(-32020, "Header mismatch"));
        case "serve":
          return json(200, served);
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
  return { check: result.checks.find((entry) => entry.id === id), sent };
}

const bodyOf = (request: SentRequest): Record<string, unknown> =>
  JSON.parse(request.rawBody || "{}");

/** The check's own requests: the ones that left the `_meta` part out. */
export function probesOf(
  sent: SentRequest[],
  ids: readonly number[]
): SentRequest[] {
  return sent.filter((request) => ids.includes(bodyOf(request).id as number));
}

/** What a check under test is, for the shared tests. */
export interface MissingMetaCheckUnderTest {
  id: MCPCheckId;
  omit: MissingMetaPart;
  /** Request ids of the tools/list probe and its server/discover fallback. */
  probeIds: readonly [number, number];
}

/** The normal client's body for the probe, with only `omit` taken out. */
function expectedBody(
  check: MissingMetaCheckUnderTest,
  id: number,
  method: string
): Record<string, unknown> {
  const body = modernRequestBody({ id, method, protocolVersion: MODERN });
  const params = body.params as Record<string, unknown>;
  const meta = params._meta as Record<string, unknown>;
  if (check.omit === "meta") delete params._meta;
  else if (check.omit === "clientCapabilities") {
    delete meta[CLIENT_CAPABILITIES_META_KEY];
  } else delete meta[PROTOCOL_VERSION_META_KEY];
  return body;
}

/** Tests that hold for every check built on the missing-`_meta` probe. */
export function describeMissingMetaProbe(check: MissingMetaCheckUnderTest) {
  const probe = async (options: FakeServerOptions = {}) => {
    const { sent } = await runAgainstFakeServer(check.id, options);
    return { sent, probes: probesOf(sent, check.probeIds) };
  };

  it("sends the normal tools/list with only that part left out", async () => {
    const { probes } = await probe();
    expect(probes).toHaveLength(1);
    expect(bodyOf(probes[0]!)).toEqual(
      expectedBody(check, check.probeIds[0], "tools/list")
    );
    const normal = modernHeaders({
      protocolVersion: MODERN,
      method: "tools/list",
    });
    for (const [name, value] of Object.entries(normal)) {
      expect(probes[0]!.headers[name.toLowerCase()]).toBe(value);
    }
  });

  it("asks again with server/discover when tools/list is not a method the server has", async () => {
    const { probes } = await probe({ noTools: true });
    expect(probes.map((request) => bodyOf(request).method)).toEqual([
      "tools/list",
      "server/discover",
    ]);
    expect(bodyOf(probes[1]!)).toEqual(
      expectedBody(check, check.probeIds[1], "server/discover")
    );
    expect(probes[1]!.headers["mcp-method"]).toBe("server/discover");
  });

  it("sends nothing on a 2025 version", async () => {
    for (const protocolVersion of ["2025-03-26", "2025-06-18", "2025-11-25"]) {
      const { check: result, sent } = await runAgainstFakeServer(check.id, {
        protocolVersion,
      });
      expect(verdict(result), protocolVersion).toBe("not-applicable");
      expect(probesOf(sent, check.probeIds), protocolVersion).toHaveLength(0);
    }
  });

  it("is left out of a default run, and refused by id, while the flag is off", async () => {
    const { check: result } = await runAgainstFakeServer(check.id, {
      flagOff: true,
      select: { categories: ["protocol"], readinessIds: [] },
    });
    expect(result).toBeUndefined();
    await expect(
      runAgainstFakeServer(check.id, { flagOff: true })
    ).rejects.toThrow(`Unknown MCP conformance check id: ${check.id}`);
  });

  it("C022: every request id is a string or an integer", async () => {
    for (const request of (await probe({ noTools: true })).probes) {
      const { id } = bodyOf(request);
      expect(typeof id === "string" || Number.isInteger(id)).toBe(true);
    }
  });

  it("C024: every message goes by POST to the MCP endpoint", async () => {
    for (const request of (await probe({ noTools: true })).probes) {
      expect(request.httpMethod).toBe("POST");
      expect(request.url).toBe("http://localhost/mcp");
    }
  });

  it("C029: every POST carries exactly one JSON-RPC message, not a batch", async () => {
    for (const request of (await probe({ noTools: true })).probes) {
      const body: unknown = JSON.parse(request.rawBody);
      expect(Array.isArray(body)).toBe(false);
      expect(body).toMatchObject({ jsonrpc: "2.0" });
    }
  });

  it("C033: every request carries MCP-Protocol-Version and Mcp-Method; neither method names a target, so no Mcp-Name is needed", async () => {
    for (const request of (await probe({ noTools: true })).probes) {
      expect(request.headers["mcp-protocol-version"]).toBe(MODERN);
      expect(request.headers["mcp-method"]).toBe(bodyOf(request).method);
      const params = bodyOf(request).params as Record<string, unknown>;
      expect(params.name).toBeUndefined();
      expect(params.uri).toBeUndefined();
    }
  });

  it("C034: every request uses a version server/discover listed", async () => {
    for (const request of (await probe({ noTools: true })).probes) {
      expect([MODERN]).toContain(request.headers["mcp-protocol-version"]);
      const params = bodyOf(request).params as Record<string, unknown>;
      const meta = (params._meta ?? {}) as Record<string, unknown>;
      // The body's version is the one thing S237 leaves out.
      if (PROTOCOL_VERSION_META_KEY in meta) {
        expect([MODERN]).toContain(meta[PROTOCOL_VERSION_META_KEY]);
      }
    }
  });

  it("C048: any Mcp-Name sent is decodable, visible ASCII", async () => {
    for (const request of (await probe({ noTools: true })).probes) {
      const name = request.headers["mcp-name"];
      if (name !== undefined) expect(name).toMatch(/^[\x21-\x7e]+$/);
    }
  });

  it("C064: no request id is null", async () => {
    for (const request of (await probe({ noTools: true })).probes) {
      expect(bodyOf(request).id).not.toBeNull();
      expect(bodyOf(request).id).not.toBeUndefined();
    }
  });

  it("C065: no request id repeats in the run", async () => {
    const { sent } = await probe({ noTools: true });
    const ids = sent
      .map((request) => bodyOf(request).id)
      .filter((id) => id !== undefined);
    expect(new Set(ids).size).toBe(ids.length);
  });
}

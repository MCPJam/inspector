/**
 * A 2026-07-28 server that sends `Mcp-Session-Id`, against the whole runner.
 *
 * "An `Mcp-Session-Id` header on a request: ignore it, and do not mint or
 * echo session IDs" (2026-07-28 streamable-http.mdx:686-692) is a SHOULD.
 * Check 35 failed such a server, and with it the run.
 *
 * Real listeners and the real client, so this covers what the unit file
 * cannot: the client-backed checks on the same server, the run's verdict, and
 * the advice that takes the check's place.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { scoreFromProtocolResult } from "../../src/conformance-score.js";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import type { MCPConformanceConfig } from "../../src/mcp-conformance/types.js";

const ADVICE = "readiness-no-session-id";

interface Fixture {
  url: string;
  /** `Mcp-Session-Id` the client sent, per request. */
  sentSessionIds: Array<string | undefined>;
  close: () => Promise<void>;
}

/**
 * A 2026-07-28 server with `server/discover` and an empty `tools/list`.
 */
async function serve(mode?: "echo" | "mint" | "tools-only"): Promise<Fixture> {
  const sentSessionIds: Array<string | undefined> = [];
  const server = http.createServer((req, res) => {
    let text = "";
    req.on("data", (chunk) => {
      text += chunk;
    });
    req.on("end", () => {
      const sent = req.headers["mcp-session-id"];
      sentSessionIds.push(Array.isArray(sent) ? sent[0] : sent);
      const headers: Record<string, string> = {
        "content-type": "application/json",
      };
      let message: { id?: unknown; method?: string };
      try {
        message = JSON.parse(text || "{}");
      } catch {
        res.writeHead(400, headers).end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405).end();
        return;
      }
      const results: Record<string, unknown> = {
        "server/discover": {
          resultType: "complete",
          supportedVersions: ["2026-07-28"],
          capabilities: { tools: {} },
          _meta: {
            "io.modelcontextprotocol/serverInfo": {
              name: "session-fixture",
              version: "1.0.0",
            },
          },
        },
        "tools/list": {
          resultType: "complete",
          tools: [],
          ttlMs: 0,
          cacheScope: "public",
        },
      };
      if (mode === "echo" && typeof sent === "string")
        headers["mcp-session-id"] = sent;
      if (
        mode === "mint" ||
        (mode === "tools-only" && message.method === "tools/list")
      ) {
        headers["mcp-session-id"] = "server-assigned";
      }
      const result = results[String(message.method)];
      res.writeHead(result ? 200 : 404, headers);
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id ?? null,
          ...(result
            ? { result }
            : { error: { code: -32601, message: "Method not found" } }),
        })
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    sentSessionIds,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const opened: Fixture[] = [];

afterEach(async () => {
  for (const fixture of opened.splice(0)) await fixture.close();
});

async function run(
  fixture: Fixture,
  options: Partial<MCPConformanceConfig> = {}
) {
  opened.push(fixture);
  return new MCPConformanceTest({
    serverUrl: fixture.url,
    protocolVersion: "2026-07-28",
    checkIds: ["modern-server-discover"],
    readinessIds: [ADVICE],
    checkTimeout: 5_000,
    __suppressTelemetry: true,
    ...options,
  }).run();
}

it.each(["echo", "mint"] as const)(
  "reports %s as advice and leaves the scored check green",
  async (mode) => {
    const fixture = await serve(mode);
    const result = await run(fixture);
    expect(fixture.sentSessionIds.filter(Boolean)).toHaveLength(1);
    expect(result.checks.map((check) => check.id)).toEqual([
      "modern-server-discover",
    ]);
    expect(result.passed).toBe(true);
    expect(scoreFromProtocolResult(result).score).toBe(100);
    expect(result.readiness).toContainEqual(
      expect.objectContaining({
        id: ADVICE,
        severity: "warning",
        details: { method: "server/discover" },
      })
    );
  }
);

it.each(["tools-list", "modern-cacheable-result-hints"] as const)(
  "warns on a tools/list header seen only by %s",
  async (id) => {
    const result = await run(await serve("tools-only"), { checkIds: [id] });
    expect(result.readiness).toContainEqual(
      expect.objectContaining({
        id: ADVICE,
        details: { method: "tools/list" },
      })
    );
    expect(
      result.passedAdvice?.some((entry) => entry.id === ADVICE)
    ).toBeFalsy();
  }
);

it("passes the advice when the server ignores the session ID", async () => {
  const result = await run(await serve());
  expect(result.readiness).toEqual([]);
  expect(result.passedAdvice?.map((entry) => entry.id)).toEqual([ADVICE]);
});

it("runs only advice for an old check selection", async () => {
  const result = await run(await serve("echo"), {
    checkIds: ["modern-no-session-id"],
    readinessIds: [],
  });
  expect(result.checks).toEqual([]);
  expect(result.readiness.map((entry) => entry.id)).toEqual([ADVICE]);
});

it("sends no session probe when the advice is disabled", async () => {
  const fixture = await serve("mint");
  const result = await run(fixture, { readinessIds: [] });
  expect(fixture.sentSessionIds.filter(Boolean)).toEqual([]);
  expect(result.readiness).toEqual([]);
});

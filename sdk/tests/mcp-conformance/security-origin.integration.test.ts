/**
 * Version sensitivity of `localhost-host-rebinding-rejected`.
 *
 * 2025-03-26 and 2025-06-18 state the Origin-validation MUST but name no
 * status, so any 4xx rejection satisfies them. 2025-11-25 added (changelog PR
 * #1439): "If the Origin header is present and invalid, servers MUST respond
 * with HTTP 403 Forbidden." The same 400-rejecting server therefore passes
 * under a 2025-06-18 pin and fails under a 2025-11-25 pin.
 *
 * A local HTTP listener checks the Host and Origin received on the wire.
 */

import http from "node:http";
import { runSecurityChecks } from "../../src/mcp-conformance/checks/security.js";
import type { MCPCheckId } from "../../src/mcp-conformance/types.js";
import { normalizeMCPConformanceConfig } from "../../src/mcp-conformance/validation.js";

async function serveStatus(
  status: number,
  denyAll = false,
  urlHost = "127.0.0.1"
) {
  const requests: { method?: string; host?: string; origin?: string }[] = [];
  const closedSessions: (string | string[] | undefined)[] = [];
  const bodies: { rpcMethod?: string; mcpMethod?: string; version?: string }[] =
    [];
  const server = http.createServer(async (req, res) => {
    const host = req.headers.host ?? "";
    const origin = req.headers.origin ?? "";
    requests.push({ method: req.method, host, origin });
    let text = "";
    for await (const chunk of req) text += String(chunk);
    bodies.push({
      rpcMethod: text
        ? (JSON.parse(text) as { method?: string }).method
        : undefined,
      mcpMethod: req.headers["mcp-method"] as string | undefined,
      version: req.headers["mcp-protocol-version"] as string | undefined,
    });
    if (host !== `${urlHost}:${req.socket.localPort}`) {
      res.writeHead(421).end();
      return;
    }
    if (req.method === "DELETE") {
      closedSessions.push(req.headers["mcp-session-id"]);
      res.writeHead(405).end();
      return;
    }
    if (status !== 200 && (denyAll || origin === "http://evil.example.com")) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "rejected" }));
      return;
    }
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Mcp-Session-Id": "origin-test-session",
    });
    res.end(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          serverInfo: { name: "origin-test", version: "1" },
        },
      })
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Server did not bind to a port");
  }
  return {
    requests,
    closedSessions,
    bodies,
    url: `http://${urlHost}:${address.port}/mcp`,
    stop: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
}

const SELECTED = new Set<MCPCheckId>(["localhost-host-rebinding-rejected"]);

describe("Origin rejection status by protocol version", () => {
  it.each([401, 403])(
    "reports a blanket %i as inconclusive",
    async (status) => {
      const server = await serveStatus(status, true);
      try {
        const config = normalizeMCPConformanceConfig({
          serverUrl: server.url,
          protocolVersion: "2025-11-25",
        });
        const results = await runSecurityChecks(
          { config, serverUrl: server.url, fetchFn: config.fetchFn },
          SELECTED
        );
        expect(results[0]).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
        });
        expect(server.requests.map(({ origin }) => origin)).toEqual([
          "http://evil.example.com",
          "",
        ]);
      } finally {
        await server.stop();
      }
    }
  );

  it.each([
    ["2025-03-26", 200, "failed"],
    ["2025-03-26", 400, "passed"],
    ["2025-03-26", 403, "passed"],
    ["2025-06-18", 200, "failed"],
    ["2025-06-18", 400, "passed"],
    ["2025-06-18", 403, "passed"],
  ] as const)(
    "%s with HTTP %i is %s",
    async (protocolVersion, status, verdict) => {
      const server = await serveStatus(status);
      try {
        const config = normalizeMCPConformanceConfig({
          serverUrl: server.url,
          protocolVersion,
          checkTimeout: 3_000,
        });
        const results = await runSecurityChecks(
          { config, serverUrl: server.url, fetchFn: config.fetchFn },
          SELECTED
        );
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({
          status: verdict,
          details: { statusCode: status },
        });
      } finally {
        await server.stop();
      }
    }
  );

  it("fails an accepted untrusted request without sending a follow-up", async () => {
    const server = await serveStatus(200);
    try {
      const config = normalizeMCPConformanceConfig({
        serverUrl: server.url,
        protocolVersion: "2025-11-25",
      });
      const results = await runSecurityChecks(
        { config, serverUrl: server.url, fetchFn: config.fetchFn },
        SELECTED
      );
      expect(results[0].status).toBe("failed");
      expect(server.requests).toEqual([
        {
          method: "POST",
          host: new URL(server.url).host,
          origin: "http://evil.example.com",
        },
      ]);
    } finally {
      await server.stop();
    }
  });

  it("requires exactly 403 under a 2025-11-25 pin", async () => {
    const server = await serveStatus(400);
    try {
      const config = normalizeMCPConformanceConfig({
        serverUrl: server.url,
        protocolVersion: "2025-11-25",
        checkTimeout: 3_000,
      });
      const results = await runSecurityChecks(
        { config, serverUrl: server.url, fetchFn: config.fetchFn },
        SELECTED
      );
      expect(results).toHaveLength(1);
      expect(results[0].status).toBe("failed");
      expect(results[0].error?.message).toMatch(/403 Forbidden/);
    } finally {
      await server.stop();
    }
  });

  it("accepts any 4xx when the run pinned no version at all", async () => {
    // The resolved version falls back to 2025-11-25 so the probe has something
    // to put on the wire, but an unpinned run asserted nothing about which
    // revision it judges — demanding 403 from it would newly fail servers that
    // passed before the requirement was sharpened.
    const server = await serveStatus(400);
    try {
      const config = normalizeMCPConformanceConfig({
        serverUrl: server.url,
        checkTimeout: 3_000,
      });
      expect(config.protocolVersion).toBeUndefined();
      const results = await runSecurityChecks(
        { config, serverUrl: server.url, fetchFn: config.fetchFn },
        SELECTED
      );
      expect(results).toHaveLength(1);
      expect(results[0].status).toBe("passed");
    } finally {
      await server.stop();
    }
  });

  it("passes a 403-rejecting server under a 2025-11-25 pin", async () => {
    const server = await serveStatus(403);
    try {
      const config = normalizeMCPConformanceConfig({
        serverUrl: server.url,
        protocolVersion: "2025-11-25",
        checkTimeout: 3_000,
      });
      const results = await runSecurityChecks(
        { config, serverUrl: server.url, fetchFn: config.fetchFn },
        SELECTED
      );
      expect(results).toHaveLength(1);
      expect(results[0].status).toBe("passed");
    } finally {
      await server.stop();
    }
  });
});

/**
 * 2026-07-28 keeps the rule word for word ("Servers MUST validate the Origin
 * header on all incoming connections"; "If the Origin header is present and
 * invalid, servers MUST respond with HTTP 403 Forbidden"), so a run pinned to
 * it grades the server instead of skipping the check as not applicable. The
 * probe is a stateless `server/discover`: that revision has no `initialize`
 * and no session, so there is no handshake to finish afterwards.
 */
describe("Origin rejection on 2026-07-28", () => {
  async function run(status: number, denyAll = false) {
    const server = await serveStatus(status, denyAll);
    try {
      const config = normalizeMCPConformanceConfig({
        serverUrl: server.url,
        protocolVersion: "2026-07-28",
        checkTimeout: 3_000,
      });
      expect(config.era).toBe("modern");
      const results = await runSecurityChecks(
        { config, serverUrl: server.url, fetchFn: config.fetchFn },
        SELECTED
      );
      expect(results).toHaveLength(1);
      return { result: results[0], server };
    } finally {
      await server.stop();
    }
  }

  it("passes a server that refuses the foreign Origin with 403", async () => {
    const { result, server } = await run(403);
    expect(result).toMatchObject({
      status: "passed",
      details: { statusCode: 403, controlStatusCode: 200 },
    });
    expect(server.requests.map(({ origin }) => origin)).toEqual([
      "http://evil.example.com",
      "",
    ]);
    // A modern request, framed as a 2026-07-28 client frames it, and nothing
    // after the control: no notifications/initialized, no session DELETE.
    expect(server.bodies).toEqual([
      {
        rpcMethod: "server/discover",
        mcpMethod: "server/discover",
        version: "2026-07-28",
      },
      {
        rpcMethod: "server/discover",
        mcpMethod: "server/discover",
        version: "2026-07-28",
      },
    ]);
  });

  it("fails a server that serves the foreign Origin", async () => {
    const { result, server } = await run(200);
    expect(result.status).toBe("failed");
    expect(server.requests).toHaveLength(1);
  });

  it("fails a server that refuses the foreign Origin with another status", async () => {
    const { result } = await run(400);
    expect(result.status).toBe("failed");
    expect(result.error?.message).toMatch(/403 Forbidden/);
  });

  it.each([401, 403])(
    "reports a blanket %i as inconclusive",
    async (status) => {
      const { result } = await run(status, true);
      expect(result).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
    }
  );
});

/**
 * A server that never answers the probe in time has not refused anything, nor
 * served the request: the check could not run, as every other check reports a
 * timeout. It used to fail the server with "Request timed out".
 */
describe("Origin probe that gets no answer in time", () => {
  it.each(["2025-11-25", "2026-07-28"])(
    "reports %s as could not run",
    async (protocolVersion) => {
      const sockets = new Set<import("node:net").Socket>();
      const server = http.createServer(() => {
        // Never answers.
      });
      server.on("connection", (socket) => sockets.add(socket));
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve)
      );
      const address = server.address();
      if (address === null || typeof address === "string") {
        throw new Error("Server did not bind to a port");
      }
      const url = `http://127.0.0.1:${address.port}/mcp`;
      try {
        const config = normalizeMCPConformanceConfig({
          serverUrl: url,
          protocolVersion,
          checkTimeout: 300,
        });
        const results = await runSecurityChecks(
          { config, serverUrl: url, fetchFn: config.fetchFn },
          SELECTED
        );
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
        });
        expect(results[0].error?.message).toMatch(/did not answer within/);
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  );
});

/**
 * The status line is the verdict for the foreign-Origin request. A server that
 * answers it with 200 and leaves the body open has already served it, so the
 * check fails on the headers instead of waiting out the body as a timeout. A
 * refusal whose body never ends still counts on its status.
 */
describe("Origin probe whose answer has headers but no end", () => {
  async function serveOpenBody(probeStatus: number) {
    const sockets = new Set<import("node:net").Socket>();
    const server = http.createServer((req, res) => {
      if (req.headers.origin === "http://evil.example.com") {
        res.writeHead(probeStatus, { "Content-Type": "text/event-stream" });
        res.flushHeaders();
        return; // The body never ends.
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            serverInfo: { name: "open-body", version: "1" },
          },
        })
      );
    });
    server.on("connection", (socket) => sockets.add(socket));
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("Server did not bind to a port");
    }
    return {
      url: `http://127.0.0.1:${address.port}/mcp`,
      stop: async () => {
        for (const socket of sockets) socket.destroy();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      },
    };
  }

  it.each(["2025-11-25", "2026-07-28"])(
    "fails a 200 on %s as soon as its headers arrive",
    async (protocolVersion) => {
      const server = await serveOpenBody(200);
      try {
        const config = normalizeMCPConformanceConfig({
          serverUrl: server.url,
          protocolVersion,
          checkTimeout: 5_000,
        });
        const startedAt = Date.now();
        const results = await runSecurityChecks(
          { config, serverUrl: server.url, fetchFn: config.fetchFn },
          SELECTED
        );
        expect(Date.now() - startedAt).toBeLessThan(2_000);
        expect(results[0]).toMatchObject({
          status: "failed",
          details: { statusCode: 200 },
        });
        expect(results[0].error?.message).toMatch(/got 200/);
      } finally {
        await server.stop();
      }
    }
  );

  it("passes a 403 whose body never ends", async () => {
    const server = await serveOpenBody(403);
    try {
      const config = normalizeMCPConformanceConfig({
        serverUrl: server.url,
        protocolVersion: "2025-11-25",
        checkTimeout: 500,
      });
      const results = await runSecurityChecks(
        { config, serverUrl: server.url, fetchFn: config.fetchFn },
        SELECTED
      );
      expect(results[0]).toMatchObject({
        status: "passed",
        details: { statusCode: 403, controlStatusCode: 200 },
      });
    } finally {
      await server.stop();
    }
  });
});

/**
 * "Servers MUST validate the Origin header on all incoming connections" names
 * no kind of server, so a remote one is probed too. What differs is the 2xx:
 * each server decides which origins it allows, and a public server may allow
 * any, so a remote server that serves the foreign Origin is a Warning
 * (could-not-run), not a Fail. A refusal is graded as on localhost.
 *
 * The IPv4-mapped loopback address reaches the local fixture while exercising
 * the same hostname branch as a remote target.
 */
const REMOTE_HOST = "[::ffff:7f00:1]";

describe("Origin rejection on a remote server", () => {
  async function runRemote(
    status: number,
    protocolVersion: string,
    denyAll = false
  ) {
    const server = await serveStatus(status, denyAll, REMOTE_HOST);
    try {
      const config = normalizeMCPConformanceConfig({
        serverUrl: server.url,
        protocolVersion,
        checkTimeout: 3_000,
      });
      const results = await runSecurityChecks(
        { config, serverUrl: server.url, fetchFn: config.fetchFn },
        SELECTED
      );
      expect(results).toHaveLength(1);
      return { result: results[0], server };
    } finally {
      await server.stop();
    }
  }

  it.each(["2025-11-25", "2026-07-28"])(
    "passes a remote server that refuses the foreign Origin with 403 on %s",
    async (protocolVersion) => {
      const { result, server } = await runRemote(403, protocolVersion);
      expect(result).toMatchObject({
        status: "passed",
        details: { statusCode: 403, controlStatusCode: 200 },
      });
      // The probe, then the control. On 2025-11-25 the handshake the control
      // opened is closed after it.
      expect(server.requests.slice(0, 2).map(({ origin }) => origin)).toEqual([
        "http://evil.example.com",
        "",
      ]);
    }
  );

  it.each(["2025-11-25", "2026-07-28"])(
    "fails a remote server that refuses with another status on %s",
    async (protocolVersion) => {
      const { result } = await runRemote(400, protocolVersion);
      expect(result.status).toBe("failed");
      expect(result.error?.message).toMatch(/403 Forbidden/);
    }
  );

  it("accepts any 4xx from a remote server on 2025-06-18", async () => {
    const { result } = await runRemote(400, "2025-06-18");
    expect(result.status).toBe("passed");
  });

  it.each(["2025-11-25", "2026-07-28"])(
    "reports a remote server that serves the foreign Origin as could not run on %s",
    async (protocolVersion) => {
      const { result, server } = await runRemote(200, protocolVersion);
      expect(result).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        details: { statusCode: 200 },
      });
      expect(result.error?.message).toMatch(/which origins it allows/);
      if (protocolVersion === "2025-11-25") {
        expect(server.requests.map(({ method }) => method)).toEqual([
          "POST",
          "DELETE",
        ]);
        expect(server.closedSessions).toEqual(["origin-test-session"]);
        expect(result.details?.handshake).toMatchObject({
          sessionCloseStatus: 405,
        });
      } else {
        expect(server.requests).toHaveLength(1);
      }
    }
  );

  it("reports a remote blanket 401 as inconclusive", async () => {
    const { result } = await runRemote(401, "2026-07-28", true);
    expect(result).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
  });
});

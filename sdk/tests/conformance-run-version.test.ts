import { afterEach, describe, expect, it, vi } from "vitest";
import { runConformance } from "../src/conformance-run.js";
import { isAuthorizationRequiredCheck } from "../src/conformance-authorization.js";
import { resolveRunProtocolVersion } from "../src/conformance-run-version.js";
import { createFixtureHandler } from "./support/dual-era-fixture.js";
import type { OAuthConformanceConfig } from "../src/oauth-conformance/types.js";

const { oauth } = vi.hoisted(() => ({ oauth: vi.fn() }));
vi.mock("../src/oauth-conformance/runner.js", () => ({
  OAuthConformanceTest: class {
    constructor(private readonly config: OAuthConformanceConfig) {}
    async run() {
      oauth(this.config);
      return {
        passed: true,
        outcome: "passed",
        protocolVersion: this.config.protocolVersion,
        registrationStrategy: "dcr",
        serverUrl: this.config.serverUrl,
        credentials: { accessToken: "issued-suite-token" },
        steps: [],
        summary: "No auth steps",
        durationMs: 0,
      };
    }
  },
}));

interface WireEntry {
  method?: string;
  version: string | null;
  proposed?: string;
}

function legacyOnly() {
  const wire: WireEntry[] = [];
  const fetchFn: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const body =
      request.method === "POST" ? JSON.parse(await request.text()) : {};
    const version = request.headers.get("mcp-protocol-version");
    wire.push({
      method: body.method,
      version,
      proposed: body.params?.protocolVersion,
    });
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const reply = (payload: object, status = 200) =>
      Response.json({ jsonrpc: "2.0", id: body.id, ...payload }, { status });
    if (
      body.method === "server/discover" ||
      (version && version !== "2025-06-18")
    ) {
      return reply(
        { error: { code: -32600, message: "Unsupported protocol version" } },
        400
      );
    }
    if (body.method === "initialize")
      return reply({
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "legacy-only", version: "1" },
        },
      });
    if (body.id === undefined) return new Response(null, { status: 202 });
    if (body.method === "tools/list")
      return reply({
        result: {
          tools: [
            {
              name: "show",
              inputSchema: { type: "object" },
              _meta: { ui: { resourceUri: "ui://fixture/widget" } },
            },
          ],
        },
      });
    if (body.method === "resources/list")
      return reply({
        result: {
          resources: [
            {
              name: "widget",
              uri: "ui://fixture/widget",
              mimeType: "text/html;profile=mcp-app",
            },
          ],
        },
      });
    if (body.method === "resources/read")
      return reply({
        result: {
          contents: [
            {
              uri: "ui://fixture/widget",
              mimeType: "text/html;profile=mcp-app",
              text: "<html><body>ok</body></html>",
            },
          ],
        },
      });
    return reply({ error: { code: -32601, message: "Method not found" } });
  };
  return { wire, fetchFn };
}

const selection = {
  protocol: { checkIds: ["modern-server-discover"] as const, readinessIds: [] },
  apps: { checkIds: ["ui-resources-readable"] as const },
  tasks: {
    checkIds: ["tasks-invalid-task-id-rejected"] as const,
    readinessIds: [],
  },
};
function options() {
  return {
    protocol: {
      checkIds: [...selection.protocol.checkIds],
      readinessIds: [],
      checkTimeout: 2_000,
    },
    apps: { checkIds: [...selection.apps.checkIds] },
    tasks: { checkIds: [...selection.tasks.checkIds], readinessIds: [] },
  };
}

afterEach(() => vi.clearAllMocks());

describe("one HTTP revision per conformance run", () => {
  it("leaves stdio negotiation unchanged even with an empty URL field", async () => {
    await expect(
      resolveRunProtocolVersion({ server: { command: "node", url: undefined } })
    ).resolves.toBeUndefined();
  });
  it("CQT-108: a 2026 run never reads legacy resources or silently runs legacy Tasks", async () => {
    const { fetchFn, wire } = legacyOnly();
    const report = await runConformance({
      server: {
        url: "https://fixture.test/mcp",
        baseFetch: fetchFn,
        supportedProtocolVersions: ["2025-06-18"],
      },
      protocolVersion: "2026-07-28",
      ...options(),
      apps: { ...options().apps, supportedProtocolVersions: ["2025-06-18"] },
      tasks: { ...options().tasks, supportedProtocolVersions: ["2025-06-18"] },
    });
    expect(report.protocolVersion).toBe("2026-07-28");
    expect(report.reports.apps?.outcome).toBe("failed");
    expect(report.reports.tasks?.outcome).toBe("failed");
    expect(
      wire.some(
        (r) => r.method === "initialize" || r.method === "resources/read"
      )
    ).toBe(false);
    expect(wire.every((r) => r.version === "2026-07-28")).toBe(true);
  });

  it("pins a legacy run despite wider saved and per-suite accept-lists", async () => {
    const { fetchFn, wire } = legacyOnly();
    const report = await runConformance({
      server: {
        url: "https://fixture.test/mcp",
        baseFetch: fetchFn,
        supportedProtocolVersions: ["2025-11-25", "2025-06-18"],
      },
      protocolVersion: "2025-06-18",
      suites: ["apps", "tasks"],
      ...options(),
      apps: { ...options().apps, supportedProtocolVersions: ["2025-11-25"] },
    });
    expect(report.reports.apps?.score?.protocolVersion).toBe("2025-06-18");
    expect(report.reports.tasks?.score?.protocolVersion).toBe("2025-06-18");
    expect(
      wire
        .filter((r) => r.method === "initialize")
        .every((r) => r.proposed === "2025-06-18")
    ).toBe(true);
  });

  it("negotiates Auto once, then uses that version in every suite including OAuth", async () => {
    const { fetchFn, wire } = legacyOnly();
    const report = await runConformance({
      server: { url: "https://fixture.test/mcp", baseFetch: fetchFn },
      suites: ["protocol", "apps", "tasks", "oauth"],
      ...options(),
      protocol: {
        checkIds: ["server-initialize"],
        readinessIds: [],
        checkTimeout: 2_000,
      },
      oauth: {
        serverUrl: "https://fixture.test/mcp",
        protocolVersion: "2026-07-28",
        registrationStrategy: "dcr",
      },
    });
    expect(wire.filter((r) => r.method === "server/discover")).toHaveLength(1);
    expect(report.protocolVersion).toBe("2025-06-18");
    for (const suite of Object.values(report.reports))
      expect(suite.score?.protocolVersion).toBe("2025-06-18");
    expect(oauth).toHaveBeenCalledWith(
      expect.objectContaining({ protocolVersion: "2025-06-18" })
    );
  });

  it("supports a modern Auto result and a shared server pin", async () => {
    const handler = createFixtureHandler({ apps: true });
    for (const pin of [undefined, "2026-07-28"] as const) {
      const baseFetch: typeof fetch = (input, init) =>
        handler.fetch(new Request(input, init));
      const report = await runConformance({
        server: {
          url: "https://fixture.test/mcp",
          baseFetch,
          mcpProtocolVersion: pin,
        },
        suites: ["apps", "tasks"],
        ...options(),
      });
      expect(report.reports.apps?.score?.protocolVersion).toBe("2026-07-28");
      expect(report.reports.tasks?.score?.protocolVersion).toBe("2026-07-28");
    }
  });

  it("lets an OAuth-only Auto run acquire its own client-credentials token", async () => {
    const baseFetch = vi.fn<typeof fetch>(
      async () => new Response("Unauthorized", { status: 401 })
    );
    const report = await runConformance({
      server: { url: "https://fixture.test/mcp", baseFetch },
      suites: ["oauth"],
      oauth: {
        serverUrl: "https://fixture.test/mcp",
        protocolVersion: "2025-11-25",
        registrationStrategy: "dcr",
        auth: { mode: "client_credentials" },
      },
    });
    expect(baseFetch).not.toHaveBeenCalled();
    expect(oauth).toHaveBeenCalledWith(
      expect.objectContaining({
        protocolVersion: "2025-11-25",
        auth: { mode: "client_credentials" },
      })
    );
    expect(report.reports.oauth?.outcome).toBe("passed");
  });

  it("still runs OAuth after an unauthenticated shared Auto connection is refused", async () => {
    const baseFetch = vi.fn<typeof fetch>(
      async () => new Response("Unauthorized", { status: 401 })
    );
    const report = await runConformance({
      server: { url: "https://fixture.test/mcp", baseFetch },
      suites: ["protocol", "apps", "tasks", "oauth"],
      oauth: {
        serverUrl: "https://fixture.test/mcp",
        protocolVersion: "2025-11-25",
        registrationStrategy: "dcr",
      },
    });
    expect(baseFetch).toHaveBeenCalled();
    expect(oauth).toHaveBeenCalledTimes(1);
    expect(report.reports.oauth?.outcome).toBe("passed");
    for (const kind of ["protocol", "apps", "tasks"] as const) {
      expect(report.reports[kind]?.outcome).toBe("incomplete");
      expect(
        isAuthorizationRequiredCheck(
          report.reports[kind]?.groups[0].cases[0] ?? {}
        )
      ).toBe(true);
    }
  });

  it("reports unresolved Auto as incomplete and starts no suites", async () => {
    const baseFetch = vi.fn<typeof fetch>(
      async () => new Response("Unauthorized", { status: 401 })
    );
    const report = await runConformance({
      server: { url: "https://fixture.test/mcp", baseFetch },
      ...options(),
    });
    expect(report.outcome).toBe("incomplete");
    expect(report.protocolVersion).toBeUndefined();
    for (const suite of Object.values(report.reports)) {
      expect(suite.groups[0].cases[0]).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
    }
    expect(oauth).not.toHaveBeenCalled();
    for (const suite of Object.values(report.reports))
      expect(isAuthorizationRequiredCheck(suite.groups[0].cases[0])).toBe(true);
  });
});

describe("shared login for CLI runs", () => {
  const url = "https://fixture.test/mcp";
  function fixture(requiredToken?: string) {
    const handler = createFixtureHandler({ apps: true });
    const calls: Array<{ authorization: string | null; method?: string }> = [];
    const baseFetch: typeof fetch = async (input, init) => {
      const req = new Request(input, init);
      const authorization = req.headers.get("authorization");
      const method =
        req.method === "POST" ? (await req.clone().json()).method : undefined;
      calls.push({ authorization, method });
      if (requiredToken && authorization !== `Bearer ${requiredToken}`) {
        return new Response("Authentication required", {
          status: 401,
          headers: { "www-authenticate": 'Bearer realm="fixture"' },
        });
      }
      return handler.fetch(req);
    };
    return { url, baseFetch, calls };
  }

  it.each([undefined, "2026-07-28"] as const)(
    "runs OAuth first and shares its token with server pin %s",
    async (pin) => {
      const { calls, ...server } = fixture("issued-suite-token");
      const login = vi.fn();
      const started: string[] = [];
      const report = await runConformance({
        server: { ...server, mcpProtocolVersion: pin },
        login,
        suites: ["protocol", "apps", "tasks", "oauth"],
        oauth: {
          serverUrl: url,
          registrationStrategy: "dcr",
          protocolVersion: "2025-11-25",
        },
        ...options(),
        onProgress: (e) => {
          if (e.status === "running") started.push(e.suiteKind);
        },
      });
      expect(started[0]).toBe("oauth");
      expect(oauth).toHaveBeenCalledWith(
        expect.objectContaining({ protocolVersion: pin ?? "2025-11-25" })
      );
      expect(login).not.toHaveBeenCalled();
      expect(report.protocolVersion).toBe("2026-07-28");
      expect(report.reports.apps?.outcome).toBe("passed");
      expect(
        calls
          .filter((c) => !!c.method)
          .every((c) => c.authorization === "Bearer issued-suite-token")
      ).toBe(true);
      expect(JSON.stringify(report)).not.toContain("issued-suite-token");
    }
  );

  it.each([undefined, "2026-07-28"] as const)(
    "logs in once on a 401 with version %s",
    async (protocolVersion) => {
      const { calls, ...server } = fixture("issued-login-token");
      const login = vi.fn(async () => "issued-login-token");
      const report = await runConformance({
        server,
        protocolVersion,
        login,
        ...options(),
      });
      expect(login).toHaveBeenCalledTimes(1);
      expect(oauth).not.toHaveBeenCalled();
      expect(calls[0].authorization).toBeNull();
      expect(report.protocolVersion).toBe("2026-07-28");
      expect(report.reports.oauth).toBeUndefined();
      expect(report.reports.apps?.outcome).toBe("passed");
      expect(calls).toContainEqual({
        method: "resources/read",
        authorization: "Bearer issued-login-token",
      });
      expect(JSON.stringify(report)).not.toContain("issued-login-token");
    }
  );

  it.each([undefined, "already-signed-in"])(
    "uses existing access (token %s) without login",
    async (accessToken) => {
      const { calls, ...server } = fixture(accessToken);
      const login = vi.fn();
      const report = await runConformance({
        server: { ...server, accessToken },
        login,
        ...options(),
      });
      expect(login).not.toHaveBeenCalled();
      expect(report.reports.apps?.outcome).toBe("passed");
      expect(calls).toContainEqual({
        method: "resources/read",
        authorization: accessToken ? `Bearer ${accessToken}` : null,
      });
    }
  );

  it("uses the fresh grant on every suite request after an explicit credential is rejected", async () => {
    const { calls, ...server } = fixture("fresh");
    const login = vi.fn(async () => "fresh");
    const run = await runConformance({
      server: {
        ...server,
        requestInit: { headers: { Authorization: "Bearer expired" } },
      },
      login,
      ...options(),
    });
    expect(login).toHaveBeenCalledTimes(1);
    const firstFresh = calls.findIndex(
      (call) => call.authorization === "Bearer fresh"
    );
    expect(firstFresh).toBeGreaterThan(0);
    expect(calls[0].authorization).toBe("Bearer expired");
    expect(
      calls
        .slice(firstFresh)
        .every((call) => call.authorization === "Bearer fresh")
    ).toBe(true);
    expect(run.reports.apps?.outcome).toBe("passed");
  });

  it("keeps the OAuth token on the resource that issued the challenge", async () => {
    const { calls, ...server } = fixture("resource-b-token");
    const login = vi.fn();
    const report = await runConformance({
      server,
      login,
      suites: ["apps", "oauth"],
      oauth: {
        serverUrl: "https://fixture.test/other-resource",
        registrationStrategy: "dcr",
        protocolVersion: "2025-11-25",
      },
      ...options(),
    });
    expect(oauth).toHaveBeenCalledTimes(1);
    expect(login).not.toHaveBeenCalled();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.authorization === null)).toBe(true);
    expect(report.reports.apps?.outcome).toBe("incomplete");
  });

  it("still runs pinned raw checks when a public server has a broken handshake", async () => {
    const login = vi.fn();
    const baseFetch = vi.fn<typeof fetch>(
      async () => new Response("broken", { status: 500 })
    );
    const report = await runConformance({
      server: { url, baseFetch },
      login,
      protocolVersion: "2026-07-28",
      suites: ["protocol"],
      protocol: {
        checkIds: ["modern-removed-methods-not-found"],
        readinessIds: [],
      },
    });
    expect(login).not.toHaveBeenCalled();
    // The probe ran and saw the 500: a plain-text 500 carries no JSON-RPC
    // error, so nothing at the MCP layer was observed to grade.
    expect(
      report.reports.protocol?.groups.flatMap((group) => group.cases)
    ).toContainEqual(
      expect.objectContaining({
        id: "modern-removed-methods-not-found",
        status: "skipped",
        skipReason: "could-not-run",
        error: expect.stringContaining("HTTP 500"),
      })
    );
  });

  it("marks protected suites incomplete when login ends without a token", async () => {
    const { calls, ...server } = fixture("unavailable");
    const login = vi.fn(async () => undefined);
    const report = await runConformance({ server, login, ...options() });
    expect(login).toHaveBeenCalledTimes(1);
    expect(calls.some((c) => c.method === "resources/read")).toBe(false);
    for (const suite of ["protocol", "apps", "tasks"] as const) {
      expect(report.reports[suite]?.score).toMatchObject({
        outcome: "incomplete",
        failed: 0,
      });
    }
  });
});

import { describe, expect, it } from "vitest";
import { AUTHORIZATION_REQUIRED_MESSAGE } from "../../src/conformance-authorization.js";
import {
  isMissingInputCheck,
  missingInputMessage,
} from "../../src/conformance-input.js";
import { LOGIN_NEEDED_MESSAGE } from "../../src/conformance-login.js";
import { MCPConformanceTest } from "../../src/mcp-conformance/index.js";
import { MCP_CHECK_IDS } from "../../src/mcp-conformance/types.js";
import { createFixtureHandler } from "../support/dual-era-fixture.js";

const ID = "notification-refusal-http-error";
const LEGACY_VERSIONS = ["2025-03-26", "2025-06-18", "2025-11-25"] as const;
const VERSIONS = [...LEGACY_VERSIONS, "2026-07-28"] as const;
const MODERN = "2026-07-28";

/** How the fixture answers a POST that holds only a notification. */
type Mode =
  | "accepts"
  | "400"
  | "400-jsonrpc"
  | "200-error"
  | "200-error-sse"
  | "200-error-bare"
  | "200-empty"
  | "204"
  | "500"
  | "gateway-502"
  | "gateway-502-json"
  | "rate-limit"
  | "login"
  | "notification-401"
  | "redirect"
  | "network";

const REFUSAL = {
  jsonrpc: "2.0",
  error: { code: -32600, message: "This server does not accept that." },
};

function notificationAnswer(mode: Mode): Response {
  switch (mode) {
    case "400":
      return new Response("Not accepted", { status: 400 });
    case "400-jsonrpc":
      return Response.json(REFUSAL, { status: 400 });
    case "200-error":
      return Response.json(REFUSAL, { status: 200 });
    case "200-error-bare":
      // An `error` object with no `jsonrpc: "2.0"`: not a JSON-RPC message.
      return Response.json({ error: REFUSAL.error }, { status: 200 });
    case "200-error-sse":
      return new Response(`data: ${JSON.stringify(REFUSAL)}\n\n`, {
        headers: { "Content-Type": "text/event-stream" },
      });
    case "200-empty":
      return new Response(null, { status: 200 });
    case "204":
      return new Response(null, { status: 204 });
    case "500":
      return new Response("Internal error", { status: 500 });
    case "gateway-502":
      return new Response("<html>Bad gateway</html>", { status: 502 });
    case "gateway-502-json":
      return Response.json({ message: "Bad gateway" }, { status: 502 });
    case "rate-limit":
      return new Response("Slow down", { status: 429 });
    case "notification-401":
      return new Response(null, { status: 401 });
    case "redirect":
      return new Response(null, { status: 304 });
    case "network":
      throw new TypeError("fetch failed");
    default:
      return new Response(null, { status: 202 });
  }
}

interface Sent {
  httpMethod: string;
  headers: Headers;
  rawBody?: string;
  body?: {
    jsonrpc?: string;
    id?: unknown;
    method?: string;
    params?: {
      requestId?: unknown;
      _meta?: Record<string, unknown>;
      protocolVersion?: string;
    };
  };
}

async function run(
  version: string,
  mode: Mode = "accepts",
  options: { newChecks?: boolean; checkIds?: string[] | null } = {}
) {
  const sent: Sent[] = [];
  const discover = createFixtureHandler();
  const checkIds =
    options.checkIds === null ? undefined : (options.checkIds ?? [ID]);
  const result = await new MCPConformanceTest({
    serverUrl: "http://localhost/mcp",
    protocolVersion: version,
    ...(checkIds ? { checkIds: checkIds as never } : {}),
    readinessIds: [],
    checkTimeout: 5_000,
    ...(options.newChecks === false ? {} : { __newChecks: true }),
    fetchFn: async (input, init) => {
      const req = new Request(input, init);
      const rawBody =
        req.method === "POST" ? await req.clone().text() : undefined;
      const body = rawBody ? JSON.parse(rawBody) : undefined;
      sent.push({
        httpMethod: req.method,
        headers: req.headers,
        rawBody,
        body,
      });
      if (mode === "login") return new Response(null, { status: 401 });
      if (req.method === "DELETE") return new Response(null, { status: 204 });
      if (body.id === undefined) return notificationAnswer(mode);
      if (body.method === "server/discover") return discover.fetch(req);
      if (body.method === "initialize") {
        return Response.json(
          {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: version,
              capabilities: {},
              serverInfo: { name: "fixture", version: "1.0.0" },
            },
          },
          { headers: { "Mcp-Session-Id": "s037-session" } }
        );
      }
      throw new Error(`Unexpected fixture request: ${body.method}`);
    },
  }).run();
  return {
    result,
    check: result.checks.find((check) => check.id === ID),
    sent,
  };
}

const methods = (sent: Sent[]) =>
  sent.map(({ httpMethod, body }) => body?.method ?? httpMethod);
const notificationOf = (sent: Sent[]) =>
  sent.find(({ body }) => body !== undefined && body.id === undefined)!;

describe(ID, () => {
  describe("rubric rows", () => {
    it.each(VERSIONS)(
      "P1: passes a refusal with HTTP 400 and a JSON-RPC error on %s",
      async (version) => {
        const { check } = await run(version, "400-jsonrpc");
        expect(check).toMatchObject({
          status: "passed",
          details: { status: 400, jsonRpcErrorBody: true },
        });
      }
    );

    it.each(VERSIONS)(
      "P1: passes a refusal with a bare HTTP 400 on %s",
      async (version) => {
        const { check } = await run(version, "400");
        expect(check).toMatchObject({
          status: "passed",
          details: { status: 400, jsonRpcErrorBody: false },
        });
      }
    );

    it.each(VERSIONS)(
      "F1: fails a refusal with HTTP 200 and a JSON-RPC error body on %s",
      async (version) => {
        const { check } = await run(version, "200-error");
        expect(check).toMatchObject({
          status: "failed",
          error: {
            message: expect.stringContaining(
              "needs an HTTP error status, like 400 Bad Request"
            ),
          },
          details: { status: 200 },
        });
      }
    );

    it.each(VERSIONS)(
      "S1: skips a server that accepts the notification with 202 on %s",
      async (version) => {
        const { check } = await run(version, "accepts");
        expect(check).toMatchObject({
          status: "skipped",
          skipReason: "not-applicable",
          details: { status: 202 },
        });
      }
    );

    it.each(VERSIONS)(
      "W1: a login wall (401) is could-not-run, as a login gap, on %s",
      async (version) => {
        const { check, sent } = await run(version, "login");
        expect(check).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
          error: { message: AUTHORIZATION_REQUIRED_MESSAGE },
        });
        expect(isMissingInputCheck(check!)).toBe(true);
        expect(missingInputMessage(check!)).toBe(LOGIN_NEEDED_MESSAGE);
        // Nothing is sent past the first 401.
        expect(methods(sent)).not.toContain("notifications/cancelled");
        expect(methods(sent)).not.toContain("notifications/initialized");
      }
    );
  });

  describe("other answers", () => {
    it("fails a JSON-RPC error carried on a 200 SSE stream", async () => {
      const { check } = await run("2025-11-25", "200-error-sse");
      expect(check?.status).toBe("failed");
    });

    it.each(["200-empty", "204"] as const)(
      "skips another 2xx with no JSON-RPC error (%s): the server did not refuse",
      async (mode) => {
        const { check } = await run("2025-11-25", mode);
        expect(check).toMatchObject({
          status: "skipped",
          skipReason: "not-applicable",
        });
      }
    );

    it.each(LEGACY_VERSIONS)(
      "is the only check that fails a refusal on HTTP 200 on %s",
      async (version) => {
        const { result } = await run(version, "200-error", {
          checkIds: [ID, "notification-post-accepted"],
        });
        const byId = (id: string) =>
          result.checks.find((check) => check.id === id);
        expect(byId(ID)?.status).toBe("failed");
        expect(byId("notification-post-accepted")).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
        });
      }
    );

    it("leaves a 200 error body that is not JSON-RPC to Notification POST Accepted", async () => {
      const { result } = await run("2025-11-25", "200-error-bare", {
        checkIds: [ID, "notification-post-accepted"],
      });
      const byId = (id: string) =>
        result.checks.find((check) => check.id === id);
      expect(byId(ID)).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
      expect(byId("notification-post-accepted")?.status).toBe("failed");
    });

    it("passes another HTTP error status the server sends (500)", async () => {
      const { check } = await run(MODERN, "500");
      expect(check).toMatchObject({
        status: "passed",
        details: { status: 500 },
      });
    });

    it.each(["gateway-502", "gateway-502-json", "rate-limit"] as const)(
      "is could-not-run when something in front of the server answered (%s)",
      async (mode) => {
        const { check } = await run("2025-06-18", mode);
        expect(check).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
        });
        expect(isMissingInputCheck(check!)).toBe(false);
      }
    );

    it.each(VERSIONS)(
      "a 401 on the notification alone is a login gap, never a pass, on %s",
      async (version) => {
        const { check } = await run(version, "notification-401");
        expect(check).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
          error: { message: AUTHORIZATION_REQUIRED_MESSAGE },
        });
      }
    );

    it("is could-not-run on a status that neither accepts nor refuses", async () => {
      const { check } = await run(MODERN, "redirect");
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
    });

    it.each([MODERN, "2025-11-25"])(
      "is could-not-run when the notification gets no answer on %s",
      async (version) => {
        const { check } = await run(version, "network");
        expect(check).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
        });
      }
    );
  });

  describe("what is sent", () => {
    it.each(LEGACY_VERSIONS)(
      "reads the handshake's own notifications/initialized on %s and closes the session",
      async (version) => {
        const { sent } = await run(version, "400-jsonrpc");
        expect(methods(sent)).toEqual([
          "initialize",
          "notifications/initialized",
          "DELETE",
        ]);
        const notification = notificationOf(sent);
        expect(notification.body).toEqual({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        });
        expect(notification.headers.get("mcp-session-id")).toBe("s037-session");
        expect(notification.headers.get("mcp-protocol-version")).toBe(version);
      }
    );

    it("sends server/discover, then notifications/cancelled for it, on 2026-07-28", async () => {
      const { sent } = await run(MODERN, "400-jsonrpc");
      // The first server/discover is the run's own version check.
      expect(methods(sent)).toEqual([
        "server/discover",
        "server/discover",
        "notifications/cancelled",
      ]);
      const notification = notificationOf(sent);
      expect(notification.body?.params?.requestId).toBe(sent[1]!.body?.id);
      expect(
        notification.body?.params?._meta?.[
          "io.modelcontextprotocol/protocolVersion"
        ]
      ).toBe(MODERN);
    });
  });

  // The 2026-07-28 probe is hand-built, so it must look like a client's request.
  describe("client rules on 2026-07-28", () => {
    const probe = async () => (await run(MODERN, "400-jsonrpc")).sent;

    it("C022: every request id is a string or an integer, and the notification has none", async () => {
      const sent = await probe();
      const withId = sent.filter(({ body }) => body && "id" in body);
      expect(withId).toHaveLength(2);
      for (const { body } of withId) {
        expect(typeof body!.id === "string" || Number.isInteger(body!.id)).toBe(
          true
        );
      }
      expect(notificationOf(sent).body).not.toHaveProperty("id");
      expect(
        Number.isInteger(notificationOf(sent).body?.params?.requestId)
      ).toBe(true);
    });

    it("C029: every POST carries exactly one JSON-RPC message, never a batch", async () => {
      for (const { httpMethod, rawBody } of await probe()) {
        expect(httpMethod).toBe("POST");
        const parsed = JSON.parse(rawBody!);
        expect(Array.isArray(parsed)).toBe(false);
        expect(parsed.jsonrpc).toBe("2.0");
      }
    });

    it("C033: every POST carries MCP-Protocol-Version and Mcp-Method, and no Mcp-Name is needed", async () => {
      for (const { headers, body } of await probe()) {
        expect(headers.get("mcp-protocol-version")).toBe(MODERN);
        expect(headers.get("mcp-method")).toBe(body!.method);
        expect(headers.get("mcp-name")).toBeNull();
        expect(headers.get("content-type")).toBe("application/json");
        expect(headers.get("accept")).toBe(
          "application/json, text/event-stream"
        );
      }
    });

    it("C064: no request id is null", async () => {
      for (const { body } of await probe()) {
        if (body && "id" in body) expect(body.id).not.toBeNull();
      }
      expect(
        notificationOf(await probe()).body?.params?.requestId
      ).not.toBeNull();
    });

    it("C065: no request id repeats in the run", async () => {
      const ids = (await probe())
        .filter(({ body }) => body && "id" in body)
        .map(({ body }) => body!.id);
      expect(new Set(ids).size).toBe(ids.length);
    });
  });

  describe("behind the conformance-new-checks flag", () => {
    const fixtureFetch = () => {
      const handler = createFixtureHandler();
      return (input: RequestInfo | URL, init?: RequestInit) =>
        handler.fetch(new Request(input, init));
    };

    it("is not in the main check list", () => {
      expect(MCP_CHECK_IDS as readonly string[]).not.toContain(ID);
    });

    it("is refused by id without the flag", async () => {
      await expect(
        run("2025-11-25", "accepts", { newChecks: false })
      ).rejects.toThrow(`Unknown MCP conformance check id: ${ID}`);
    });

    it("is left out of a default transport run without the flag, and in it with the flag", async () => {
      const off = await new MCPConformanceTest({
        serverUrl: "http://localhost/mcp",
        protocolVersion: MODERN,
        categories: ["transport"],
        readinessIds: [],
        checkTimeout: 5_000,
        fetchFn: fixtureFetch(),
      }).run();
      expect(off.checks.map((check) => check.id)).not.toContain(ID);

      const on = await new MCPConformanceTest({
        serverUrl: "http://localhost/mcp",
        protocolVersion: MODERN,
        categories: ["transport"],
        readinessIds: [],
        checkTimeout: 5_000,
        __newChecks: true,
        fetchFn: fixtureFetch(),
      }).run();
      expect(on.checks.map((check) => check.id)).toContain(ID);
    });
  });
});

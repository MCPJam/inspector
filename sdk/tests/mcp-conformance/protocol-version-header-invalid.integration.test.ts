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

const ID = "protocol-version-header-invalid-rejected";
const VERSIONS = ["2025-06-18", "2025-11-25"] as const;
const BAD_VERSION = "1999-01-01";
const SERVER_URL = "http://localhost/mcp";

/** How the fixture answers a request whose version header is not the session's. */
type Mode =
  | "400"
  | "400-bare"
  | "serves"
  | "serves-sse"
  | "status200"
  | "status404"
  | "gateway-502"
  | "login"
  | "probe-401"
  | "redirect"
  | "network"
  | "initialize-refused";

interface Sent {
  url: string;
  httpMethod: string;
  headers: Headers;
  rawBody?: string;
  body?: { jsonrpc?: string; id?: unknown; method?: string };
}

const refusal = (id: unknown) => ({
  jsonrpc: "2.0",
  id,
  error: {
    code: -32600,
    message: `Unsupported MCP-Protocol-Version: ${BAD_VERSION}`,
  },
});

async function run(
  version: string,
  mode: Mode = "400",
  options: { newChecks?: boolean } = {}
) {
  const sent: Sent[] = [];
  const discover = createFixtureHandler();
  const result = await new MCPConformanceTest({
    serverUrl: SERVER_URL,
    protocolVersion: version,
    checkIds: [ID],
    readinessIds: [],
    checkTimeout: 5_000,
    ...(options.newChecks === false ? {} : { __newChecks: true }),
    fetchFn: async (input, init) => {
      const req = new Request(input, init);
      const rawBody =
        req.method === "POST" ? await req.clone().text() : undefined;
      const body = rawBody ? JSON.parse(rawBody) : undefined;
      sent.push({
        url: req.url,
        httpMethod: req.method,
        headers: req.headers,
        rawBody,
        body,
      });
      if (mode === "login") return new Response(null, { status: 401 });
      if (req.method === "DELETE") return new Response(null, { status: 204 });
      if (body.method === "server/discover") return discover.fetch(req);
      if (body.method === "initialize") {
        if (mode === "initialize-refused") {
          return Response.json(
            {
              jsonrpc: "2.0",
              id: body.id,
              error: { code: -32603, message: "No" },
            },
            { status: 500 }
          );
        }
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
          { headers: { "Mcp-Session-Id": "audit-103-session" } }
        );
      }
      if (body.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      if (body.method !== "ping") {
        throw new Error(`Unexpected fixture request: ${body.method}`);
      }
      const served = { jsonrpc: "2.0", id: body.id, result: {} };
      if (req.headers.get("mcp-protocol-version") === version) {
        return Response.json(served);
      }
      switch (mode) {
        case "400":
          return Response.json(refusal(body.id), { status: 400 });
        case "400-bare":
          return new Response("Bad Request", { status: 400 });
        case "serves":
          return Response.json(served);
        case "serves-sse":
          return new Response(`data: ${JSON.stringify(served)}\n\n`, {
            headers: { "Content-Type": "text/event-stream" },
          });
        case "status200":
          return Response.json(refusal(body.id), { status: 200 });
        case "status404":
          return Response.json(refusal(body.id), { status: 404 });
        case "gateway-502":
          return new Response("<html>Bad gateway</html>", { status: 502 });
        case "probe-401":
          return new Response(null, { status: 401 });
        case "redirect":
          return new Response(null, { status: 304 });
        case "network":
          throw new TypeError("fetch failed");
        default:
          throw new Error(`Unexpected mode: ${mode}`);
      }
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
const probeOf = (sent: Sent[]) =>
  sent.find(({ body }) => body?.method === "ping")!;

describe(ID, () => {
  describe("rubric rows", () => {
    it.each(VERSIONS)(
      "P1: passes HTTP 400 for MCP-Protocol-Version: 1999-01-01 on %s",
      async (version) => {
        const { check } = await run(version, "400");
        expect(check).toMatchObject({
          status: "passed",
          details: { status: 400, sentHeader: BAD_VERSION },
        });
      }
    );

    it.each(VERSIONS)(
      "F1: fails a server that serves the request (HTTP 200 with a result) on %s",
      async (version) => {
        const { check } = await run(version, "serves");
        expect(check).toMatchObject({
          status: "failed",
          error: { message: expect.stringContaining("instead of refusing it") },
          details: { status: 200, served: true },
        });
      }
    );

    it.each(VERSIONS)(
      "F2: fails a refusal with HTTP 200 on %s",
      async (version) => {
        const { check } = await run(version, "status200");
        expect(check).toMatchObject({
          status: "failed",
          error: {
            message: expect.stringContaining("refused a request"),
          },
          details: { status: 200, served: false, error: { code: -32600 } },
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
        expect(methods(sent)).toEqual(["initialize"]);
      }
    );

    it("Skip: 2025-03-26 has no MCP-Protocol-Version header, so nothing is sent", async () => {
      const { check, sent } = await run("2025-03-26", "serves");
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
        error: {
          message:
            "This check applies from protocol version 2025-06-18 onward.",
        },
      });
      expect(sent).toEqual([]);
    });

    it("Skip: 2026-07-28 has its own check, so the probe is not sent", async () => {
      const { check, sent } = await run("2026-07-28", "serves");
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
      expect(methods(sent)).not.toContain("ping");
      expect(methods(sent)).not.toContain("initialize");
    });
  });

  describe("other answers", () => {
    it("passes a bare HTTP 400 with no JSON-RPC body: the rule names only the status", async () => {
      const { check } = await run("2025-11-25", "400-bare");
      expect(check?.status).toBe("passed");
    });

    it("fails a result served on an SSE stream", async () => {
      const { check } = await run("2025-11-25", "serves-sse");
      expect(check).toMatchObject({
        status: "failed",
        details: { served: true },
      });
    });

    it("fails a JSON-RPC refusal on another error status (404)", async () => {
      const { check } = await run("2025-06-18", "status404");
      expect(check).toMatchObject({
        status: "failed",
        details: { status: 404, served: false },
      });
    });

    it("is could-not-run when something in front of the server answered (502)", async () => {
      const { check } = await run("2025-11-25", "gateway-502");
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
      });
      expect(isMissingInputCheck(check!)).toBe(false);
    });

    it("a 401 on the probe alone is a login gap, never a fail", async () => {
      const { check } = await run("2025-11-25", "probe-401");
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "could-not-run",
        error: { message: AUTHORIZATION_REQUIRED_MESSAGE },
      });
    });

    it.each(["redirect", "network", "initialize-refused"] as const)(
      "is could-not-run when there is no answer to grade (%s)",
      async (mode) => {
        const { check, sent } = await run("2025-11-25", mode);
        expect(check).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
        });
        if (mode === "initialize-refused") {
          expect(methods(sent)).not.toContain("ping");
        }
      }
    );
  });

  describe("the probe is the client's request with only the header value changed", () => {
    it.each(VERSIONS)("on %s", async (version) => {
      const { sent } = await run(version, "400");
      expect(methods(sent)).toEqual([
        "initialize",
        "notifications/initialized",
        "ping",
        "DELETE",
      ]);
      const probe = probeOf(sent);
      expect(probe.body).toEqual({
        jsonrpc: "2.0",
        id: probe.body!.id,
        method: "ping",
      });
      expect(probe.headers.get("mcp-protocol-version")).toBe(BAD_VERSION);
      expect(probe.headers.get("mcp-session-id")).toBe("audit-103-session");
      expect(probe.headers.get("content-type")).toBe("application/json");
      expect(probe.headers.get("accept")).toBe(
        "application/json, text/event-stream"
      );
      // The session is closed with the version it was opened on.
      const closing = sent.at(-1)!;
      expect(closing.headers.get("mcp-protocol-version")).toBe(version);
      expect(closing.headers.get("mcp-session-id")).toBe("audit-103-session");
    });
  });

  describe("client rules", () => {
    const probe = async () => (await run("2025-11-25", "400")).sent;

    it("C003: notifications/initialized is sent after initialize and before the probe", async () => {
      const sent = await probe();
      expect(methods(sent).slice(0, 3)).toEqual([
        "initialize",
        "notifications/initialized",
        "ping",
      ]);
      expect(sent[1]!.headers.get("mcp-session-id")).toBe("audit-103-session");
      expect(sent[1]!.headers.get("mcp-protocol-version")).toBe("2025-11-25");
    });

    it("C022: every request id is a string or an integer", async () => {
      const withId = (await probe()).filter(({ body }) => body && "id" in body);
      expect(withId.map(({ body }) => body!.method)).toEqual([
        "initialize",
        "ping",
      ]);
      for (const { body } of withId) {
        expect(typeof body!.id === "string" || Number.isInteger(body!.id)).toBe(
          true
        );
      }
    });

    it("C024: every JSON-RPC message goes by POST to the MCP endpoint", async () => {
      const sent = await probe();
      for (const { url, httpMethod, body } of sent) {
        expect(url).toBe(SERVER_URL);
        if (body !== undefined) expect(httpMethod).toBe("POST");
      }
      expect(sent.filter(({ body }) => body !== undefined)).toHaveLength(3);
    });

    it("C029: every POST carries exactly one JSON-RPC message, never a batch", async () => {
      for (const { rawBody } of await probe()) {
        if (rawBody === undefined) continue;
        const parsed = JSON.parse(rawBody);
        expect(Array.isArray(parsed)).toBe(false);
        expect(parsed.jsonrpc).toBe("2.0");
      }
    });

    it("C064: no request id is null", async () => {
      for (const { body } of await probe()) {
        if (body && "id" in body) expect(body.id).not.toBeNull();
      }
    });

    it("C065: no request id repeats within the session", async () => {
      const ids = (await probe())
        .filter(({ body }) => body && "id" in body)
        .map(({ body }) => body!.id);
      expect(ids).toHaveLength(2);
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
        run("2025-11-25", "400", { newChecks: false })
      ).rejects.toThrow(`Unknown MCP conformance check id: ${ID}`);
    });

    it("is left out of a default protocol run without the flag, and in it with the flag", async () => {
      const config = {
        serverUrl: SERVER_URL,
        protocolVersion: "2026-07-28",
        categories: ["protocol" as const],
        readinessIds: [],
        checkTimeout: 5_000,
      };
      const off = await new MCPConformanceTest({
        ...config,
        fetchFn: fixtureFetch(),
      }).run();
      expect(off.checks.map((check) => check.id)).not.toContain(ID);
      const on = await new MCPConformanceTest({
        ...config,
        __newChecks: true,
        fetchFn: fixtureFetch(),
      }).run();
      expect(on.checks.map((check) => check.id)).toContain(ID);
    });
  });
});

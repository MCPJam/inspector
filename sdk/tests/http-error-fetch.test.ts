import { describe, expect, it, vi } from "vitest";
import {
  InsufficientScopeError,
  SdkHttpError,
  SdkErrorCode,
  PROTOCOL_VERSION_META_KEY,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import {
  authChallengeOperationKey,
  wrapFetchForHttpErrors,
  type AuthChallengeRecorder,
} from "../src/mcp-client-manager/http-error-fetch.js";
import { attachRecordedAuthChallenge } from "../src/mcp-client-manager/auth-challenge-isolation.js";
import { extractAuthChallenge } from "../src/mcp-client-manager/errors.js";

const url = new URL("https://example.test/mcp");
const challenge =
  'Bearer resource_metadata="https://example.test/.well-known/oauth-protected-resource/mcp", scope_mode="disabled"';

function transportFor(fetchFn: typeof fetch) {
  return new StreamableHTTPClientTransport(url, {
    fetch: wrapFetchForHttpErrors(fetchFn, false),
  });
}

const request = {
  jsonrpc: "2.0" as const,
  id: 1,
  method: "tools/call",
  params: { name: "ProtectedTool", arguments: {} },
};

describe("Streamable HTTP error diagnostics", () => {
  it.each([
    [429, "30"],
    [429, "Mon, 21 Sep 2026 12:00:00 GMT"],
    [503, "30"],
    [503, "Mon, 21 Sep 2026 12:00:00 GMT"],
    [429, "not-a-delay"],
    [429, ""],
  ])(
    "preserves raw Retry-After on HTTP %s (%j) without replaying the call",
    async (status, retryAfter) => {
      const fetchFn = vi.fn(
        async () =>
          new Response("slow down", {
            status,
            headers: {
              "Retry-After": retryAfter,
              "Set-Cookie": "private-session=secret",
            },
          })
      );
      const transport = transportFor(fetchFn as typeof fetch);

      const error = await transport.send(request).catch((error) => error);

      expect(error).toBeInstanceOf(SdkHttpError);
      expect(error.status).toBe(status);
      expect(error.data).toEqual({
        status,
        statusText: "",
        text: "slow down",
        retryAfter,
      });
      expect(fetchFn).toHaveBeenCalledTimes(1);
      expect(error.message).not.toContain("private-session");
    }
  );

  it("does not invent Retry-After when the server sends none", async () => {
    const fetchFn = vi.fn(
      async () => new Response("slow down", { status: 429 })
    );
    const transport = transportFor(fetchFn as typeof fetch);

    const error = await transport.send(request).catch((error) => error);

    expect(error).toBeInstanceOf(SdkHttpError);
    expect(error.data).not.toHaveProperty("retryAfter");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("surfaces the status and challenge for an empty 401 through the transport", async () => {
    const transport = transportFor(
      vi.fn(
        async () =>
          new Response(null, {
            status: 401,
            statusText: "Unauthorized",
            headers: { "WWW-Authenticate": challenge },
          })
      ) as typeof fetch
    );

    const error = await transport.send(request).catch((error) => error);
    expect(error).toBeInstanceOf(SdkHttpError);
    expect(error.status).toBe(401);
    expect(error.statusText).toBe("Unauthorized");
    expect(error.code).toBe(SdkErrorCode.ClientHttpAuthentication);
    expect(error.data).toMatchObject({
      status: 401,
      text: "",
      authChallenge: {
        source: "http_401",
        resourceMetadataUrl:
          "https://example.test/.well-known/oauth-protected-resource/mcp",
        facets: {
          challengeHeader: "bearer",
          hasResourceMetadata: true,
          hasScope: false,
          hasErrorParams: false,
        },
      },
    });
    expect(error.message).toContain("HTTP 401 Unauthorized");
    expect(error.message).toContain("(empty body)");
    expect(error.message).toContain(`WWW-Authenticate: ${challenge}`);
  });

  it.each(["resources/read", "prompts/get"])(
    "preserves a 401 challenge on %s, which the transport would drop",
    async (method) => {
      const transport = transportFor(
        vi.fn(
          async () =>
            new Response(null, {
              status: 401,
              headers: {
                "WWW-Authenticate": 'Bearer scope="orders:read"',
              },
            })
        ) as typeof fetch
      );
      const error = await transport
        .send({ ...request, method, params: { uri: "orders://recent" } })
        .catch((error) => error);
      expect(error).toBeInstanceOf(SdkHttpError);
      expect(error.status).toBe(401);
      expect(error.data.authChallenge).toMatchObject({
        source: "http_401",
        requiredScope: "orders:read",
        facets: { challengeHeader: "bearer", hasScope: true },
      });
    }
  );

  it.each([
    [undefined, "none"],
    ["Bearer", "bearer"],
    ['Basic realm="x"', "other-scheme"],
  ])(
    "recognizes a 401 with WWW-Authenticate %j as a challenge",
    async (header, challengeHeader) => {
      const transport = transportFor(
        vi.fn(
          async () =>
            new Response(null, {
              status: 401,
              headers: header ? { "WWW-Authenticate": header } : {},
            })
        ) as typeof fetch
      );
      const error = await transport.send(request).catch((error) => error);
      expect(error.data.authChallenge).toMatchObject({
        source: "http_401",
        facets: { challengeHeader },
      });
    }
  );

  it("classifies a non-insufficient-scope 403 as forbidden, with no sign-in challenge", async () => {
    const transport = transportFor(
      vi.fn(
        async () =>
          new Response("no", {
            status: 403,
            headers: { "WWW-Authenticate": 'Bearer error="invalid_token"' },
          })
      ) as typeof fetch
    );
    const error = await transport.send(request).catch((error) => error);
    expect(error.code).toBe(SdkErrorCode.ClientHttpForbidden);
    expect(error.data).not.toHaveProperty("authChallenge");
  });

  it("records the challenge for the auth-provider path, which drops the header", async () => {
    const recorder: AuthChallengeRecorder = {};
    const response = new Response(null, {
      status: 401,
      headers: { "WWW-Authenticate": challenge },
    });
    const wrapped = wrapFetchForHttpErrors(
      vi.fn(async () => response) as typeof fetch,
      true,
      recorder
    );
    expect(
      await wrapped(url, { method: "POST", body: JSON.stringify(request) })
    ).toBe(response);
    expect(recorder.last).toMatchObject({
      status: 401,
      challenge: { source: "http_401", facets: { challengeHeader: "bearer" } },
    });
  });

  it("does not record a 401 on initialize, which is a connect-time sign-in", async () => {
    const recorder: AuthChallengeRecorder = {};
    const response = new Response(null, {
      status: 401,
      headers: { "WWW-Authenticate": challenge },
    });
    const wrapped = wrapFetchForHttpErrors(
      vi.fn(async () => response) as typeof fetch,
      true,
      recorder
    );
    expect(
      await wrapped(url, {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 0,
          method: "initialize",
          params: {},
        }),
      })
    ).toBe(response);
    expect(recorder.last).toBeUndefined();
  });

  it("keeps each operation's 401 apart, so concurrent calls never swap challenges", async () => {
    const recorder: AuthChallengeRecorder = {};
    const challengeFor = (tool: string) =>
      `Bearer resource_metadata="https://example.test/${tool}", scope="${tool}:read"`;
    // B's refusal lands after A's, as when both calls are in flight.
    const wrapped = wrapFetchForHttpErrors(
      vi.fn(async (_input: unknown, init?: RequestInit) => {
        const tool = JSON.parse(String(init?.body)).params.name;
        return new Response(null, {
          status: 401,
          headers: { "WWW-Authenticate": challengeFor(tool) },
        });
      }) as typeof fetch,
      true,
      recorder
    );
    const callFor = (tool: string) => ({
      method: "POST",
      body: JSON.stringify({
        ...request,
        params: { name: tool, arguments: {} },
      }),
    });
    await wrapped(url, callFor("a"));
    await wrapped(url, callFor("b"));

    expect(
      recorder.byOperation?.get(authChallengeOperationKey("tools/call", "a"))
        ?.challenge.requiredScope
    ).toBe("a:read");
    expect(
      recorder.byOperation?.get(authChallengeOperationKey("tools/call", "b"))
        ?.challenge.requiredScope
    ).toBe("b:read");
  });

  it("attaches only the failing operation's own challenge", () => {
    const startedAt = Date.now();
    const recorded = (scope: string) => ({
      status: 401 as const,
      at: startedAt,
      challenge: {
        source: "http_401" as const,
        requiredScope: scope,
        facets: {
          challengeHeader: "bearer" as const,
          hasResourceMetadata: false,
          hasScope: true,
          hasErrorParams: false,
        },
      },
    });
    const keyA = authChallengeOperationKey("tools/call", "a");
    const keyB = authChallengeOperationKey("tools/call", "b");
    const recorder: AuthChallengeRecorder = {
      // B was refused last; A must still get A's challenge.
      byOperation: new Map([
        [keyA, recorded("a:read")],
        [keyB, recorded("b:read")],
      ]),
      last: recorded("b:read"),
    };
    const unauthorized = () =>
      Object.assign(new Error("Unauthorized"), { name: "UnauthorizedError" });

    const errorA = unauthorized();
    attachRecordedAuthChallenge(recorder, errorA, startedAt, keyA);
    expect(extractAuthChallenge(errorA)?.requiredScope).toBe("a:read");

    // An operation with no key of its own is never handed another's.
    const unkeyed = unauthorized();
    attachRecordedAuthChallenge(recorder, unkeyed, startedAt, undefined);
    expect(extractAuthChallenge(unkeyed)).toBeUndefined();
  });

  it("preserves a non-empty response body even without a reason phrase", async () => {
    const transport = transportFor(
      vi.fn(
        async () => new Response('{"error":"invalid_token"}', { status: 401 })
      ) as typeof fetch
    );
    await expect(transport.send(request)).rejects.toThrow(
      'Error POSTing to endpoint (HTTP 401): {"error":"invalid_token"}'
    );
  });

  it("preserves network errors without adding an HTTP status", async () => {
    const error = new TypeError("fetch failed", {
      cause: new Error("ECONNREFUSED"),
    });
    const transport = transportFor(
      vi.fn(async () => {
        throw error;
      }) as typeof fetch
    );
    await expect(transport.send(request)).rejects.toBe(error);
  });

  it("delivers successful tool results unchanged", async () => {
    const result = {
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text: "hello" }] },
    };
    const transport = transportFor(
      vi.fn(async () => Response.json(result)) as typeof fetch
    );
    const onmessage = vi.fn();
    transport.onmessage = onmessage;
    await transport.send(request);
    expect(onmessage.mock.calls[0][0]).toEqual(result);
  });

  it.each([401, 403])(
    "leaves %s responses intact for the auth provider",
    async (status) => {
      const response = new Response("auth response", {
        status,
        headers: { "WWW-Authenticate": challenge },
      });
      const wrapped = wrapFetchForHttpErrors(
        vi.fn(async () => response) as typeof fetch,
        true
      );
      expect(
        await wrapped(url, { method: "POST", body: JSON.stringify(request) })
      ).toBe(response);
      expect(response.bodyUsed).toBe(false);
      expect(response.headers.get("www-authenticate")).toBe(challenge);
    }
  );

  it("lets insufficient_scope 403 reach step-up without an auth provider", async () => {
    const transport = new StreamableHTTPClientTransport(url, {
      fetch: wrapFetchForHttpErrors(
        vi.fn(
          async () =>
            new Response(null, {
              status: 403,
              headers: {
                "WWW-Authenticate":
                  'Bearer error="insufficient_scope", scope="tools:write"',
              },
            })
        ) as typeof fetch,
        false
      ),
      onInsufficientScope: "throw",
    });
    const error = await transport.send(request).catch((error) => error);
    expect(error).toBeInstanceOf(InsufficientScopeError);
    expect(error.requiredScope).toBe("tools:write");
  });

  it.each([301, 302, 303, 307, 308])(
    "leaves a %s on a protected call for the transport's redirect follower",
    async (status) => {
      for (const method of ["tools/call", "resources/read", "prompts/get"]) {
        const response = new Response('{"redirect": "/mcp"}', {
          status,
          headers: { location: "/mcp", "content-type": "application/json" },
        });
        const wrapped = wrapFetchForHttpErrors(
          vi.fn(async () => response) as typeof fetch,
          false
        );
        expect(
          await wrapped(url, {
            method: "POST",
            redirect: "manual",
            body: JSON.stringify({ ...request, method }),
          })
        ).toBe(response);
        expect(response.bodyUsed).toBe(false);
      }
    }
  );

  it("leaves the optional GET listen stream response intact", async () => {
    const response = new Response(null, { status: 405 });
    const wrapped = wrapFetchForHttpErrors(
      vi.fn(async () => response) as typeof fetch,
      false
    );
    expect(await wrapped(url, { method: "GET" })).toBe(response);
  });

  it("still reports non-auth HTTP failures when an auth provider exists", async () => {
    const wrapped = wrapFetchForHttpErrors(
      vi.fn(
        async () =>
          new Response("unavailable", {
            status: 503,
            statusText: "Service Unavailable",
          })
      ) as typeof fetch,
      true
    );
    await expect(
      wrapped(url, { method: "POST", body: JSON.stringify(request) })
    ).rejects.toThrow("HTTP 503 Service Unavailable");
  });

  it("leaves version negotiation responses intact", async () => {
    const response = new Response(null, { status: 401 });
    const wrapped = wrapFetchForHttpErrors(
      vi.fn(async () => response) as typeof fetch,
      false
    );
    expect(
      await wrapped(url, {
        method: "POST",
        body: JSON.stringify({ ...request, method: "initialize" }),
      })
    ).toBe(response);
    expect(response.bodyUsed).toBe(false);
  });

  it("dispatches modern JSON-RPC errors carried by HTTP 400", async () => {
    const error = {
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32602, message: "Invalid arguments" },
    };
    const transport = transportFor(
      vi.fn(async () => Response.json(error, { status: 400 })) as typeof fetch
    );
    transport.setProtocolVersion("2026-07-28");
    const onmessage = vi.fn();
    transport.onmessage = onmessage;
    await transport.send({
      ...request,
      params: {
        ...request.params,
        _meta: { [PROTOCOL_VERSION_META_KEY]: "2026-07-28" },
      },
    });
    expect(onmessage.mock.calls[0][0]).toEqual(error);
  });
});

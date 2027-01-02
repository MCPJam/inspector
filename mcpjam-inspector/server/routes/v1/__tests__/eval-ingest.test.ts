import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

// Covers the v1 eval-ingestion proxies: project-path injection (`default`
// alias vs explicit id), body/status passthrough in both directions, and
// local input validation. The backend behavior behind the proxy is covered
// by mcpjam-backend's sdkEvalsIngestScope tests.

const { validateGuestTokenMock } = vi.hoisted(() => ({
  validateGuestTokenMock: vi.fn(),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: validateGuestTokenMock,
}));

import v1Routes from "../index.js";
import { v1BodyLimit } from "../../../middleware/v1-body-limit.js";
import {
  resetTokenExchangeCacheForTests,
  tokenExchangeCacheForTests,
} from "../../../services/token-exchange.js";

function makeApp(): Hono {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return app;
}

function request(
  app: Hono,
  path: string,
  body: string,
  token = "tok"
): Promise<Response> {
  return Promise.resolve(
    app.request(path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body,
    })
  );
}

function backendResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("v1 eval admission with an exchanged API key", () => {
  const key = "sk_test_eval_admission";
  const backend = "https://eval-backend.example.com";
  const genericRefusal = { code: "UNAUTHORIZED", message: "Missing or invalid bearer token" };
  const liveBinding = { mcpjamOrganizationId: "org" };
  const defsPath = "/api/v1/built-in-tools/browser/definitions";

  function missingBinding(): Response {
    return Response.json({ ok: false, error: "Binding not found" }, { status: 404 });
  }

  function fixture() {
    const exchange = vi.fn(() => Response.json({
      ok: true,
      token: "delegated-test-bearer",
      expiresAt: Date.now() + 600_000,
      apiKeyId: "key-id",
      userId: "user",
      externalId: "external-user",
      organizationId: "org",
    }));
    const binding = vi.fn(async () => Response.json(liveBinding));
    const forward = vi.fn((_path: string) => Response.json({ ok: true }));
    vi.stubGlobal("fetch", async (input: URL | string, init?: RequestInit) => {
      const url = new URL(input);
      expect(url.origin).toBe(backend);
      if (url.pathname === "/web/token-exchange") return exchange();
      if (url.pathname === "/internal/v1/workos-api-key-bindings") {
        expect(init?.method).toBe("GET");
        return binding();
      }
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer delegated-test-bearer",
      );
      return forward(url.pathname);
    });
    const app = makeApp();
    return {
      app, exchange, binding, forward,
      post: (operation: string) =>
        request(app, `/api/v1/projects/default/eval-ingest/${operation}`, "{}", key),
    };
  }

  beforeEach(() => {
    resetTokenExchangeCacheForTests();
    vi.stubEnv("CONVEX_HTTP_URL", backend);
    vi.stubEnv("INSPECTOR_SERVICE_TOKEN", "test-service-token");
  });

  afterEach(() => {
    resetTokenExchangeCacheForTests();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each(["start-run", "pay-iteration"])(
    "forwards warm %s while Inspector-only callers wait for one binding check",
    async (operation) => {
      const { app, post, binding, exchange, forward } = fixture();
      expect((await post(operation)).status).toBe(200);
      const started = Promise.withResolvers<void>();
      const lookup = Promise.withResolvers<Response>();
      binding.mockImplementationOnce(() => {
        started.resolve();
        return lookup.promise;
      });
      const inspectorCall = () => app.request(defsPath, {
        headers: { authorization: `Bearer ${key}` },
      });
      const inspectorFirst = inspectorCall();
      await started.promise;
      const forwarded = post(operation);
      const inspectorSecond = inspectorCall();
      try {
        expect((await forwarded).status).toBe(200);
        expect(forward).toHaveBeenNthCalledWith(2, `/v1/evals/ingest/${operation}`);
        expect(exchange).toHaveBeenCalledTimes(1);
      } finally {
        lookup.resolve(missingBinding());
      }
      for (const response of await Promise.all([inspectorFirst, inspectorSecond])) {
        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({ details: { reason: "ORPHANED_KEY" } });
      }
      expect(binding).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["start-run", "ORPHANED_KEY"],
    ["pay-iteration", "EXPIRED_KEY"],
    ["pay-iteration", null],
  ])("preserves the first warm %s refusal (%s) and evicts without replay", async (operation, reason) => {
    const { post, binding, exchange, forward } = fixture();
    expect((await post(operation)).status).toBe(200);
    forward.mockReturnValueOnce(Response.json(genericRefusal, { status: 401 }));

    if (reason === "ORPHANED_KEY") {
      binding.mockResolvedValueOnce(missingBinding());
    } else if (reason === "EXPIRED_KEY") {
      binding.mockResolvedValueOnce(Response.json({ ...liveBinding, expiresAt: Date.now() - 1 }));
    } else {
      binding.mockRejectedValueOnce(new Error("binding lookup unavailable"));
    }

    const response = await post(operation);
    expect(response.status).toBe(401);
    const body: unknown = await response.json();
    if (reason) expect(body).toMatchObject({ code: "UNAUTHORIZED", details: { reason } });
    else expect(body).toEqual(genericRefusal);
    expect(binding).toHaveBeenCalledTimes(1);
    expect(forward).toHaveBeenCalledTimes(2);
    expect(exchange).toHaveBeenCalledTimes(1);
    expect(tokenExchangeCacheForTests().values).toEqual([]);

    exchange.mockReturnValueOnce(Response.json({ reason: "invalid_key" }, { status: 401 }));
    expect((await post(operation)).status).toBe(401);
    expect(exchange).toHaveBeenCalledTimes(2);
    expect(forward).toHaveBeenCalledTimes(2);
  });

  it("requires a binding check for other ingest posts", async () => {
    const { post, binding, forward } = fixture();
    expect((await post("start-run")).status).toBe(200);
    binding.mockResolvedValueOnce(missingBinding());
    expect((await post("report")).status).toBe(401);
    expect(binding).toHaveBeenCalledTimes(1);
    expect(forward).toHaveBeenCalledTimes(1);
  });
});

describe("v1 eval-ingest proxies", () => {
  const originalEnv = { CONVEX_HTTP_URL: process.env.CONVEX_HTTP_URL };
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_HTTP_URL = "https://convex-http.example.com";
    validateGuestTokenMock.mockResolvedValue({ valid: false });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalEnv.CONVEX_HTTP_URL) {
      process.env.CONVEX_HTTP_URL = originalEnv.CONVEX_HTTP_URL;
    } else {
      delete process.env.CONVEX_HTTP_URL;
    }
  });

  it("forwards the identity start route with scoped project and replay response", async () => {
    const fetchMock = vi.fn(async () => backendResponse(200, { ok: true, runStartId: "start", organizationId: "org", projectId: "project" }));
    global.fetch = fetchMock;
    const res = await request(makeApp(), "/api/v1/projects/project/eval-ingest/start-run", JSON.stringify({ runStartId: "start", plannedIterations: 2 }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ runStartId: "start", organizationId: "org" });
    expect(fetchMock.mock.calls[0]).toBeDefined();
  });

  it.each(["start-run", "pay-iteration"])("forwards %s rate-limit headers", async (operation) => {
    const headers = {
      "Retry-After": "2",
      "X-RateLimit-Limit": "10",
      "X-RateLimit-Remaining": "0",
      "X-RateLimit-Reset": "1",
      "X-MCPJam-RateLimit-Reason": "org-rate",
    };
    const body = { code: "RATE_LIMITED", message: "Too many requests. Wait and try again." };
    global.fetch = vi.fn(async () => Response.json(body, { status: 429, headers }));
    const response = await request(makeApp(), `/api/v1/projects/default/eval-ingest/${operation}`, "{}");
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual(body);
    for (const [header, value] of Object.entries(headers)) {
      expect(response.headers.get(header)).toBe(value);
      expect(response.headers.get("Access-Control-Expose-Headers")).toContain(header);
    }
  });

  it("forwards the body to the backend ingest route and passes the response through", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      backendResponse(200, {
        ok: true,
        suiteId: "suite_1",
        runId: "run_1",
        status: "completed",
      })
    );
    global.fetch = fetchMock as never;

    const res = await request(
      makeApp(),
      "/api/v1/projects/default/eval-ingest/report",
      JSON.stringify({ suiteName: "smoke", results: [{ passed: true }] })
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, runId: "run_1" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe(
      "https://convex-http.example.com/v1/evals/ingest/report"
    );
    expect((init as RequestInit).method).toBe("POST");
    expect(
      (init as { headers: Record<string, string> }).headers.authorization
    ).toBe("Bearer tok");
  });

  it("omits projectId for the `default` alias and overwrites it for explicit ids", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(backendResponse(200, { ok: true }));
    global.fetch = fetchMock as never;

    await request(
      makeApp(),
      "/api/v1/projects/default/eval-ingest/runs/start",
      JSON.stringify({
        suiteName: "s",
        externalRunId: "r1",
        projectId: "smuggled",
      })
    );
    const defaultPayload = JSON.parse(
      String((fetchMock.mock.calls[0][1] as RequestInit).body)
    );
    expect(defaultPayload).not.toHaveProperty("projectId");

    await request(
      makeApp(),
      "/api/v1/projects/jd7abc/eval-ingest/runs/start",
      JSON.stringify({
        suiteName: "s",
        externalRunId: "r1",
        projectId: "smuggled",
      })
    );
    const explicitPayload = JSON.parse(
      String((fetchMock.mock.calls[1][1] as RequestInit).body)
    );
    expect(explicitPayload.projectId).toBe("jd7abc");
  });

  it("passes backend v1 error envelopes through verbatim", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      backendResponse(403, {
        code: "FORBIDDEN",
        message: "API key is not scoped to this organization",
      })
    ) as never;

    const res = await request(
      makeApp(),
      "/api/v1/projects/jd7other/eval-ingest/runs/finalize",
      JSON.stringify({ runId: "run_1", externalRunId: "r1" })
    );

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "FORBIDDEN" });
  });

  it("rejects malformed JSON locally with a v1 VALIDATION_ERROR", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as never;

    const res = await request(
      makeApp(),
      "/api/v1/projects/default/eval-ingest/runs/iterations",
      "{not json"
    );

    expect(res.status).toBe(400);
    expect(((await res.json()) as { code?: string }).code).toBe(
      "VALIDATION_ERROR"
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects valid non-object JSON bodies before touching the backend", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as never;

    for (const body of ["null", "1", '"x"', "[]"]) {
      const res = await request(
        makeApp(),
        "/api/v1/projects/default/eval-ingest/report",
        body
      );
      expect(res.status, body).toBe(400);
      expect(((await res.json()) as { code?: string }).code, body).toBe(
        "VALIDATION_ERROR"
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("covers every ingest suffix the SDK reporter calls", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(backendResponse(200, { ok: true }));
    global.fetch = fetchMock as never;

    const suffixes = [
      "report",
      "runs/start",
      "runs/iterations",
      "runs/finalize",
      "artifacts/upload-url",
    ];
    for (const suffix of suffixes) {
      const res = await request(
        makeApp(),
        `/api/v1/projects/default/eval-ingest/${suffix}`,
        JSON.stringify({})
      );
      expect(res.status, suffix).toBe(200);
    }
    expect(fetchMock).toHaveBeenCalledTimes(suffixes.length);
  });
});

describe("v1 eval-ingest artifacts proxy", () => {
  const originalEnv = { CONVEX_HTTP_URL: process.env.CONVEX_HTTP_URL };
  const originalFetch = global.fetch;

  /** The production mount: the v1 body cap in front of the v1 router. */
  function makeMountedApp(): Hono {
    const app = new Hono();
    app.use("/api/v1/*", v1BodyLimit());
    app.route("/api/v1", v1Routes);
    return app;
  }

  function postArtifact(
    app: Hono,
    project: string,
    body: Uint8Array<ArrayBuffer> | string,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    return Promise.resolve(
      app.request(`/api/v1/projects/${project}/eval-ingest/artifacts`, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          Authorization: "Bearer tok",
          ...headers,
        },
        body,
      }),
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_HTTP_URL = "https://convex-http.example.com";
    validateGuestTokenMock.mockResolvedValue({ valid: false });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalEnv.CONVEX_HTTP_URL) {
      process.env.CONVEX_HTTP_URL = originalEnv.CONVEX_HTTP_URL;
    } else {
      delete process.env.CONVEX_HTTP_URL;
    }
  });

  it("forwards the raw bytes and content type and passes the storage id back", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        backendResponse(200, { ok: true, storageId: "kg2_artifact" }),
      );
    global.fetch = fetchMock as never;

    const res = await postArtifact(
      makeMountedApp(),
      "default",
      "<html>widget</html>",
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, storageId: "kg2_artifact" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    // `default` omits the project so the backend resolves the key org's own.
    expect(String(url)).toBe(
      "https://convex-http.example.com/v1/evals/ingest/artifacts",
    );
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "content-type": "text/plain; charset=utf-8",
      authorization: "Bearer tok",
    });
    expect(new TextDecoder().decode(init.body as Uint8Array)).toBe(
      "<html>widget</html>",
    );
  });

  it("names an explicit project in the query string", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        backendResponse(200, { ok: true, storageId: "kg2_artifact" }),
      );
    global.fetch = fetchMock as never;

    await postArtifact(makeMountedApp(), "jd7abc", "x");

    expect(String(fetchMock.mock.calls[0][0])).toBe(
      "https://convex-http.example.com/v1/evals/ingest/artifacts?projectId=jd7abc",
    );
  });

  it("accepts an artifact above the 1MB JSON cap", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        backendResponse(200, { ok: true, storageId: "kg2_artifact" }),
      );
    global.fetch = fetchMock as never;
    const artifact = new Uint8Array(2 * 1024 * 1024 + 1).fill(120);

    const res = await postArtifact(makeMountedApp(), "default", artifact);

    expect(res.status).toBe(200);
    const forwarded = (fetchMock.mock.calls[0][1] as RequestInit)
      .body as Uint8Array;
    expect(Buffer.compare(Buffer.from(forwarded), Buffer.from(artifact))).toBe(
      0,
    );
  });

  it("keeps the 1MB cap on the JSON ingest routes", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as never;

    const res = await Promise.resolve(
      makeMountedApp().request("/api/v1/projects/default/eval-ingest/report", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer tok",
        },
        body: JSON.stringify({ pad: "x".repeat(1024 * 1024) }),
      }),
    );

    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses an artifact past 20 MiB without forwarding it", async () => {
    const fetchMock = vi.fn();
    global.fetch = fetchMock as never;

    const declared = await postArtifact(makeMountedApp(), "default", "x", {
      "Content-Length": String(20 * 1024 * 1024 + 1),
    });
    const streamed = await postArtifact(
      makeMountedApp(),
      "default",
      new Uint8Array(20 * 1024 * 1024 + 1),
    );

    for (const res of [declared, streamed]) {
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code?: string }).code).toBe(
        "VALIDATION_ERROR",
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [400, "VALIDATION_ERROR"],
    [401, "UNAUTHORIZED"],
    [403, "FORBIDDEN"],
  ])("passes a backend %i through verbatim", async (status, code) => {
    global.fetch = vi
      .fn()
      .mockResolvedValue(
        backendResponse(status, { code, message: `refused: ${code}` }),
      ) as never;

    const res = await postArtifact(makeMountedApp(), "default", "x");

    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ code, message: `refused: ${code}` });
  });

  it("passes a 429 and its Retry-After through", async () => {
    global.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({ code: "RATE_LIMITED", message: "Slow down" }),
        {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "7" },
        },
      ),
    ) as never;

    const res = await postArtifact(makeMountedApp(), "default", "x");

    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("7");
    expect(await res.json()).toMatchObject({ code: "RATE_LIMITED" });
  });
});

/**
 * The measured blind spot (2026-08-15): 44 rows on this route in 72h carried
 * `internal_error` 500 with no message, no slug, and no origin, so the
 * MCPJam-fault monitor could never see them.
 *
 * `v1OnError` declares `mcpjam_internal` for the whole v1 router, and that
 * declaration applies to the UNCLASSIFIED 5xx only — `INTERNAL_ERROR` is the
 * one code asserting nothing about a hop. These pin both halves of that rule
 * on the route the measurement came from.
 */
describe("v1 eval-ingest — failure attribution", () => {
  const originalEnv = { CONVEX_HTTP_URL: process.env.CONVEX_HTTP_URL };
  const originalFetch = global.fetch;

  function appCapturingMeta(): { app: Hono; meta: () => unknown } {
    let captured: unknown;
    const app = new Hono();
    app.use("*", async (c, next) => {
      await next();
      captured = c.get("webErrorMeta" as never);
    });
    app.route("/api/v1", v1Routes);
    return { app, meta: () => captured };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_HTTP_URL = "https://convex-http.example.com";
    validateGuestTokenMock.mockResolvedValue({ valid: false });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    process.env.CONVEX_HTTP_URL = originalEnv.CONVEX_HTTP_URL;
  });

  it("owns an unclassified 500 — the exact class that was invisible", async () => {
    // End-to-end, not a composition guess: boundary promotion -> mapErrorToV1
    // -> v1OnError -> webErrorMeta. Every link has silently dropped the origin
    // at some point in this program's history.
    global.fetch = vi.fn().mockRejectedValue(new Error("boom")) as never;
    const { app, meta } = appCapturingMeta();

    await request(
      app,
      "/api/v1/projects/default/eval-ingest/report",
      JSON.stringify({ results: [] })
    );

    expect(meta()).toMatchObject({ origin: "mcpjam", code: "INTERNAL_ERROR" });
    // And a real message, where the row used to carry none at all.
    expect(String((meta() as { message?: string }).message)).toContain("boom");
  });

  it("does NOT claim a connection-class failure, even on this route", async () => {
    // `SERVER_UNREACHABLE` carries positive evidence about an upstream hop, and
    // a boundary declaration must not overrule evidence. Documented gap rather
    // than an oversight: on a route whose only outbound hop IS our own Convex
    // this reads conservatively, and closing it needs a narrower signal than a
    // router-wide declaration — not a louder one.
    global.fetch = vi
      .fn()
      .mockRejectedValue(new TypeError("fetch failed")) as never;
    const { app, meta } = appCapturingMeta();

    await request(
      app,
      "/api/v1/projects/default/eval-ingest/report",
      JSON.stringify({ results: [] })
    );

    expect(meta()).toMatchObject({ code: "SERVER_UNREACHABLE" });
    expect((meta() as { origin?: string }).origin).not.toBe("mcpjam");
  });

  it("does NOT claim a caller's own bad input", async () => {
    // Returned, not thrown, so it never reaches `v1OnError` — this is the path
    // `v1Error`'s own stash covers. It must still never read `mcpjam`.
    const { app, meta } = appCapturingMeta();

    await request(
      app,
      "/api/v1/projects/default/eval-ingest/report",
      "not json at all"
    );

    expect(meta()).toMatchObject({ code: "VALIDATION_ERROR" });
    expect((meta() as { origin?: string }).origin).not.toBe("mcpjam");
  });

  it("stashes meta for a RETURNED timeout, which never reaches v1OnError", async () => {
    global.fetch = vi.fn().mockRejectedValue(
      Object.assign(new Error("The operation was aborted"), {
        name: "AbortError",
      })
    ) as never;
    const { app, meta } = appCapturingMeta();

    await request(
      app,
      "/api/v1/projects/default/eval-ingest/report",
      JSON.stringify({ results: [] })
    );

    // A 504 that returns directly: before the backstop in `v1Error` this row
    // logged as the bare `internal_error` fallback with no message.
    expect(meta()).toMatchObject({ code: "TIMEOUT", status: 504 });
  });
});

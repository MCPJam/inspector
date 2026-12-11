/**
 * Document policies from the security headers middleware (MJ-016).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono, type Context } from "hono";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const mockConfig = vi.hoisted(() => ({ hosted: false }));

vi.mock("../../config.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../config.js")>();
  return {
    ...actual,
    get HOSTED_MODE() {
      return mockConfig.hosted;
    },
    SANDBOX_HOSTS: new Set(["sandbox.mcpjam.test"]),
  };
});

vi.mock("../../env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../env.js")>();
  return {
    ...actual,
    getInspectorClientRuntimeConfig: () => ({
      convexUrl: "https://rt.mcpjam.test",
      convexSiteUrl: "https://rt-http.mcpjam.test",
      workosClientId: "client_123",
      workosApiHostname: "auth.mcpjam.test",
    }),
  };
});

const {
  DOCUMENT_CONTENT_SECURITY_POLICY,
  DOCUMENT_PERMISSIONS_POLICY,
  UNFRAMEABLE_DOCUMENT_CONTENT_SECURITY_POLICY,
  buildReportOnlyContentSecurityPolicy,
  documentScriptNonce,
  resetContentSecurityPolicyForTests,
  securityHeadersMiddleware,
  withScriptNonce,
} = await import("../security-headers.js");

function createApp(): Hono {
  const app = new Hono();
  app.use("*", securityHeadersMiddleware);
  app.get("/", (c) => c.html("<!doctype html><title>app</title>"));
  app.get("/api/data", (c) => c.json({ ok: true }));
  app.get("/mock-consent", (c) => c.html("<!doctype html><title>app</title>"));
  // Mirrors the SPA document handlers in server/index.ts and server/app.ts:
  // inline scripts written into the document carry the response's nonce.
  app.get("/document", (c) => {
    const nonce = documentScriptNonce(c);
    const scripts = [
      `<script>window.__MCP_SESSION_TOKEN__="token";</script>`,
      `<script>window.__MCP_RUNTIME_CONFIG__={};</script>`,
    ].map((script) => withScriptNonce(script, nonce));
    return c.html(
      `<!doctype html><html><head>${scripts.join("")}</head></html>`,
    );
  });
  app.get("/own-policy", (c) => {
    c.header("Content-Security-Policy", "frame-ancestors https://host.test");
    return c.html("<!doctype html><title>own</title>");
  });
  return app;
}

function directives(policy: string | null): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const directive of (policy ?? "").split(";")) {
    const [name, ...sources] = directive.trim().split(/\s+/);
    if (name) out.set(name, sources);
  }
  return out;
}

function inlineScriptNonces(html: string): Array<string | null> {
  return Array.from(
    html.matchAll(/<script(?: nonce="([^"]*)")?>/gi),
    (match) => match[1] ?? null,
  );
}

describe("securityHeadersMiddleware document policies", () => {
  beforeEach(() => {
    mockConfig.hosted = false;
    resetContentSecurityPolicyForTests();
    // Sample every document unless a test says otherwise.
    vi.spyOn(Math, "random").mockReturnValue(0);
  });
  afterEach(() => {
    mockConfig.hosted = false;
    resetContentSecurityPolicyForTests();
    vi.restoreAllMocks();
  });

  it("enforces frame-ancestors and object-src on HTML documents", async () => {
    expect(DOCUMENT_CONTENT_SECURITY_POLICY).toBe(
      "frame-ancestors 'self'; object-src 'none'",
    );
    const res = await createApp().request("/");
    expect(res.headers.get("Content-Security-Policy")).toBe(
      DOCUMENT_CONTENT_SECURITY_POLICY,
    );
    const enforced = directives(res.headers.get("Content-Security-Policy"));
    expect(enforced.get("frame-ancestors")).toEqual(["'self'"]);
    expect(enforced.get("object-src")).toEqual(["'none'"]);
    expect([...enforced.keys()]).toEqual(["frame-ancestors", "object-src"]);
    // The pre-existing headers are unchanged.
    expect(res.headers.get("X-Frame-Options")).toBe("SAMEORIGIN");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  });

  it("lets no one frame the consent page for mock sign-in", async () => {
    const res = await createApp().request("/mock-consent?mock=m1&request=r1");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Content-Security-Policy")).toBe(
      UNFRAMEABLE_DOCUMENT_CONTENT_SECURITY_POLICY,
    );
    const enforced = directives(res.headers.get("Content-Security-Policy"));
    expect(enforced.get("frame-ancestors")).toEqual(["'none'"]);
    expect(enforced.get("object-src")).toEqual(["'none'"]);
  });

  it("keeps base-uri out of the enforcing policy and in the report-only one", async () => {
    mockConfig.hosted = true;
    const res = await createApp().request("/");
    const enforced = directives(res.headers.get("Content-Security-Policy"));
    expect(enforced.has("base-uri")).toBe(false);
    const reportOnly = directives(
      res.headers.get("Content-Security-Policy-Report-Only"),
    );
    expect(reportOnly.get("base-uri")).toEqual(["'self'"]);
  });

  it("leaves non-HTML responses without a policy outside hosted mode", async () => {
    const res = await createApp().request("/api/data");
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
    expect(res.headers.get("Content-Security-Policy-Report-Only")).toBeNull();
    expect(res.headers.get("Permissions-Policy")).toBeNull();
  });

  it.each(["https", "http"])(
    "preserves document policies with conditional HSTS over %s",
    async (scheme) => {
      mockConfig.hosted = true;
      const res = await createApp().request("/", {
        headers: { "x-forwarded-proto": scheme },
      });

      expect(res.headers.get("Strict-Transport-Security")).toBe(
        scheme === "https" ? "max-age=31536000" : null,
      );
      expect(res.headers.get("Content-Security-Policy")).toBe(
        DOCUMENT_CONTENT_SECURITY_POLICY,
      );
      expect(res.headers.get("Permissions-Policy")).toBe(
        DOCUMENT_PERMISSIONS_POLICY,
      );
      expect(res.headers.get("Content-Security-Policy-Report-Only")).toBe(
        buildReportOnlyContentSecurityPolicy(),
      );
    },
  );

  it.each([
    [
      "x-forwarded-proto: https",
      "http://app.test/",
      { "x-forwarded-proto": "https" },
    ],
    [
      "a multi-hop x-forwarded-proto",
      "http://app.test/",
      { "x-forwarded-proto": "https, http" },
    ],
    ["an https:// request URL", "https://app.test/", {}],
  ])("sends HSTS in hosted mode over %s", async (_label, url, headers) => {
    mockConfig.hosted = true;
    const res = await createApp().request(url, { headers });
    expect(res.headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000",
    );
  });

  it("omits HSTS in hosted mode when the client-facing hop is plain HTTP", async () => {
    mockConfig.hosted = true;
    const res = await createApp().request("https://app.test/", {
      headers: { "x-forwarded-proto": "http" },
    });
    expect(res.headers.get("Strict-Transport-Security")).toBeNull();
  });

  // A local run behind a TLS proxy is served on https://localhost, where HSTS
  // would pin every localhost port to HTTPS. Outside hosted mode neither the
  // URL nor a client-supplied x-forwarded-proto turns it on.
  it.each([
    [
      "x-forwarded-proto: https",
      "http://localhost/",
      { "x-forwarded-proto": "https" },
    ],
    ["an https:// request URL", "https://localhost/", {}],
  ])("omits HSTS outside hosted mode over %s", async (_label, url, headers) => {
    const res = await createApp().request(url, { headers });
    expect(res.headers.get("Strict-Transport-Security")).toBeNull();
  });

  it("sends the report-only policy on hosted non-document responses", async () => {
    mockConfig.hosted = true;
    const res = await createApp().request("/api/data");
    expect(res.headers.get("Content-Security-Policy-Report-Only")).toBe(
      buildReportOnlyContentSecurityPolicy(),
    );
    // The document policies stay document-only.
    expect(res.headers.get("Content-Security-Policy")).toBeNull();
    expect(res.headers.get("Permissions-Policy")).toBeNull();
  });

  it("denies unused hardware features and leaves SEP-1865 grants unlisted", async () => {
    const res = await createApp().request("/");
    const policy = res.headers.get("Permissions-Policy");
    expect(policy).toBe(DOCUMENT_PERMISSIONS_POLICY);
    // Every listed feature is fully denied.
    for (const entry of (policy ?? "").split(",")) {
      expect(entry.trim()).toMatch(/^[a-z-]+=\(\)$/);
    }
    // The features MCP Apps iframes are granted per-resource (SEP-1865) and
    // the media features embeds rely on must stay unlisted: listing one here
    // would deny it for every descendant iframe regardless of `allow=`.
    for (const feature of [
      "camera",
      "microphone",
      "geolocation",
      "clipboard-write",
      "fullscreen",
      "autoplay",
      "payment",
      "picture-in-picture",
    ]) {
      expect(policy).not.toContain(`${feature}=`);
    }
  });

  it("keeps a route's own policy without a report-only beside it", async () => {
    mockConfig.hosted = true;
    const res = await createApp().request("/own-policy");
    expect(res.headers.get("Content-Security-Policy")).toBe(
      "frame-ancestors https://host.test",
    );
    expect(res.headers.get("Content-Security-Policy-Report-Only")).toBeNull();
  });

  it("sets the policy on a response whose headers cannot be changed in place", async () => {
    const upstream = new Response("<!doctype html><title>up</title>", {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
    const headers = upstream.headers;
    Object.defineProperty(upstream, "headers", {
      value: new Proxy(headers, {
        get(target, prop) {
          if (prop === "set") {
            return () => {
              throw new TypeError("immutable");
            };
          }
          const value = Reflect.get(target, prop);
          return typeof value === "function" ? value.bind(target) : value;
        },
      }),
    });
    const ctx = {
      header: vi.fn(),
      req: { path: "/" },
      res: upstream,
    } as unknown as Context;

    await securityHeadersMiddleware(ctx, async () => {});

    expect(ctx.res).not.toBe(upstream);
    expect(ctx.res.headers.get("Content-Security-Policy")).toBe(
      DOCUMENT_CONTENT_SECURITY_POLICY,
    );
    expect(await ctx.res.text()).toBe("<!doctype html><title>up</title>");
  });

  it("sends the report-only policy only in hosted mode", async () => {
    const local = await createApp().request("/");
    expect(local.headers.get("Content-Security-Policy-Report-Only")).toBeNull();

    mockConfig.hosted = true;
    const hosted = await createApp().request("/");
    expect(hosted.headers.get("Content-Security-Policy-Report-Only")).toBe(
      buildReportOnlyContentSecurityPolicy(),
    );
    // Report-only never replaces the enforcing policy.
    expect(hosted.headers.get("Content-Security-Policy")).toBe(
      DOCUMENT_CONTENT_SECURITY_POLICY,
    );
  });

  it("allows the document's inline scripts by the nonce they carry", async () => {
    mockConfig.hosted = true;
    const res = await createApp().request("/document");
    const html = await res.text();

    const nonces = inlineScriptNonces(html);
    expect(nonces).toHaveLength(2);
    const [nonce] = nonces;
    expect(nonce).toMatch(/^[A-Za-z0-9+/]{22}==$/);
    expect(nonces).toEqual([nonce, nonce]);

    const policy = res.headers.get("Content-Security-Policy-Report-Only");
    expect(policy).toBe(
      buildReportOnlyContentSecurityPolicy(
        undefined,
        undefined,
        undefined,
        nonce!,
      ),
    );
    expect(directives(policy).get("script-src")).toContain(`'nonce-${nonce}'`);
    // The enforcing policy has no script-src to carry a nonce.
    expect(res.headers.get("Content-Security-Policy")).toBe(
      DOCUMENT_CONTENT_SECURITY_POLICY,
    );
  });

  it("issues a fresh nonce for each response", async () => {
    mockConfig.hosted = true;
    const app = createApp();
    const first = inlineScriptNonces(
      await (await app.request("/document")).text(),
    )[0];
    const second = inlineScriptNonces(
      await (await app.request("/document")).text(),
    )[0];
    expect(first).not.toBe(second);
  });

  it("leaves script-src without a nonce when the document issued none", async () => {
    mockConfig.hosted = true;
    const res = await createApp().request("/");
    const scriptSrc =
      directives(res.headers.get("Content-Security-Policy-Report-Only")).get(
        "script-src",
      ) ?? [];
    expect(scriptSrc.some((source) => source.startsWith("'nonce-"))).toBe(
      false,
    );
  });

  it("never advertises a native report endpoint on hosted responses", async () => {
    mockConfig.hosted = true;
    for (const random of [0, 0.049, 0.5, 1]) {
      vi.mocked(Math.random).mockReturnValue(random);
      const response = await createApp().request("/document?code=SECRET");
      const policy = response.headers.get("Content-Security-Policy-Report-Only");
      expect(policy).toMatch(/^default-src 'self'; /);
      expect(policy).not.toMatch(/report-uri|report-to|SECRET/);
      expect(response.headers.get("Content-Security-Policy")).toBe(DOCUMENT_CONTENT_SECURITY_POLICY);
    }
  });
});

// Source text, like entrypoint-parity.test.ts: importing server/index.ts
// would bind a port.
describe.each(["index.ts", "app.ts"])("server/%s document handler", (file) => {
  const source = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "../..", file),
    "utf8",
  );

  it("writes every inline script with the response's nonce", () => {
    expect(source).toContain("documentScriptNonce(c)");
    const literals = [...source.matchAll(/`<script>/g)];
    // Local session-token scripts were removed; index alone has a CLI config literal.
    expect(literals.length).toBe(file === "index.ts" ? 1 : 0);
    for (const literal of literals) {
      expect(source.slice(0, literal.index)).toMatch(/withScriptNonce\(\s*$/);
    }
    expect(source).toMatch(
      /withScriptNonce\(runtimeConfigScript, scriptNonce\)/,
    );
    expect(source).toMatch(
      /withScriptNonce\(\s*buildGuestBootstrapScript\(session\),\s*scriptNonce,?\s*\)/,
    );
  });
});

describe("withScriptNonce", () => {
  it("adds the nonce to the leading script tag only", () => {
    expect(
      withScriptNonce('<script>window.x="<script>";</script>', "abc+/="),
    ).toBe('<script nonce="abc+/=">window.x="<script>";</script>');
  });

  it("matches the tag name in any case", () => {
    expect(withScriptNonce("<SCRIPT>x</SCRIPT>", "n")).toBe(
      '<script nonce="n">x</SCRIPT>',
    );
  });

  it("leaves anything that is not an inline script element unchanged", () => {
    expect(withScriptNonce("<scripts>", "n")).toBe("<scripts>");
    expect(withScriptNonce("<meta name=x>", "n")).toBe("<meta name=x>");
  });
});

describe("buildReportOnlyContentSecurityPolicy", () => {
  it("builds each directive from the runtime config", () => {
    const policy = directives(buildReportOnlyContentSecurityPolicy());

    expect(policy.get("script-src")).toEqual([
      "'self'",
      "'unsafe-eval'",
      "https://js.stripe.com",
      "https://*.js.stripe.com",
      "https://maps.googleapis.com",
    ]);
    expect(policy.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(policy.get("font-src")).toEqual(["'self'", "data:"]);
    expect(policy.get("connect-src")).toEqual(
      expect.arrayContaining([
        "'self'",
        "https://rt.mcpjam.test",
        "wss://rt.mcpjam.test",
        "https://rt-http.mcpjam.test",
        "wss://rt-http.mcpjam.test",
        "https://auth.mcpjam.test",
        "https://api.stripe.com",
        "https://maps.googleapis.com",
        "https://r.stripe.com",
      ]),
    );
    expect(policy.get("frame-src")).toEqual([
      "'self'",
      "https://sandbox.mcpjam.test",
      "https://*.sandbox.mcpjam.test",
      "https://js.stripe.com",
      "https://*.js.stripe.com",
      "https://hooks.stripe.com",
      "https://m.stripe.network",
      "https://www.youtube.com",
    ]);
    expect(policy.get("img-src")).toEqual([
      "'self'",
      "data:",
      "blob:",
      "https:",
    ]);
    expect(policy.get("worker-src")).toEqual(["'self'", "blob:"]);
    expect(policy.get("base-uri")).toEqual(["'self'"]);
    expect(policy.has("report-uri")).toBe(false);
    expect(policy.get("default-src")).toEqual(["'self'"]);
  });

  it("retains Sentry's connect origin without adding a native report endpoint", () => {
    const policy = directives(buildReportOnlyContentSecurityPolicy(
      { convexUrl: "https://rt.mcpjam.test" }, new Set(),
      "https://publickey@o123.ingest.us.sentry.io/456",
    ));
    expect(policy.has("report-uri")).toBe(false);
    expect(policy.has("report-to")).toBe(false);
    expect(policy.get("connect-src")).toContain("https://o123.ingest.us.sentry.io");
  });

  it("includes eligible campaign websites in the hosted connect policy", () => {
    const production = directives(buildReportOnlyContentSecurityPolicy()).get("connect-src");
    expect(production).toEqual(expect.arrayContaining(["https://mcpjam.com", "https://www.mcpjam.com"]));
    const staging = directives(buildReportOnlyContentSecurityPolicy({
      signupCampaignAppOrigin: "https://app.stage.test",
      signupCampaignWebsiteOrigins: "https://site.stage.test,https://*.stage.test,http://other.test,https://path.test/path",
    })).get("connect-src");
    expect(staging).toContain("https://site.stage.test");
    for (const excluded of ["https://*.stage.test", "http://other.test", "https://path.test", "https://mcpjam.com"]) {
      expect(staging).not.toContain(excluded);
    }
  });

  it("allows the events inbox origin the hosted feed connects to", () => {
    const saved = process.env.EVENTS_INBOX_URL;
    try {
      delete process.env.EVENTS_INBOX_URL;
      expect(
        directives(buildReportOnlyContentSecurityPolicy({}, new Set(), "")).get(
          "connect-src",
        ),
      ).toContain("https://hooks.mcpjam.com");
      process.env.EVENTS_INBOX_URL = "https://hooks.mcpjam.test/";
      expect(
        directives(buildReportOnlyContentSecurityPolicy({}, new Set(), "")).get(
          "connect-src",
        ),
      ).toContain("https://hooks.mcpjam.test");
    } finally {
      if (saved === undefined) delete process.env.EVENTS_INBOX_URL;
      else process.env.EVENTS_INBOX_URL = saved;
    }
  });

  it("omits report-uri when the DSN cannot be parsed", () => {
    const policy = directives(
      buildReportOnlyContentSecurityPolicy({}, new Set(), "not a dsn"),
    );
    expect(policy.has("report-uri")).toBe(false);
  });
});

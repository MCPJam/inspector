import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { injectDocumentConfigScripts } from "../document-head-scripts.js";

const app = new Hono().get("/", (c) =>
  c.html(injectDocumentConfigScripts("<head></head>", c, "nonce-1")),
);

describe("injectDocumentConfigScripts", () => {
  afterEach(() => vi.unstubAllEnvs());

  // A local npx, Docker or desktop install has no Cloudflare edge in front of
  // it, so its page gets the same consent gate as an unknown hosted visitor.
  it("asks a local install's visitor for consent", async () => {
    vi.stubEnv("MCPJAM_EDGE_SECRET", "");
    vi.stubEnv("MCPJAM_EDGE_SECRET_PREVIOUS", "");
    vi.stubEnv("MCPJAM_TRUSTED_CLIENT_IP_HEADER", "");

    const res = await app.request("http://localhost:6274/");

    expect(await res.text()).toContain(
      '<script nonce="nonce-1">window.__MCPJAM_ANALYTICS_CONSENT_REQUIRED__=true;</script></head>',
    );
  });
});

import { describe, it, expect, vi } from "vitest";
import { Hono } from "hono";
import {
  webBodyLimit,
  DEFAULT_WEB_BODY_LIMIT,
  CHAT_V2_WEB_BODY_LIMIT,
  AUDIO_WEB_BODY_LIMIT,
  PLUGIN_CONTEXT_WEB_BODY_LIMIT,
} from "../web-body-limit";

function buildApp() {
  const app = new Hono();
  app.use("/api/web/*", webBodyLimit());
  // Handlers consume the body — hono's bodyLimit counts bytes as the stream
  // is read, so a handler that never reads would never trip the cap. (The
  // upload route's own 30MB cap is out of scope; we only assert which
  // requests the blanket middleware lets through.)
  const readBody = async (c: any) => {
    await c.req.text();
    return c.json({ ok: true });
  };
  app.post("/api/web/computers/upload", readBody);
  app.put("/api/web/computers/upload", readBody);
  app.post("/api/web/browser-profiles/upload", readBody);
  app.put("/api/web/browser-profiles/upload", readBody);
  app.post("/api/web/browser-profiles/commit", readBody);
  app.post("/api/web/other", readBody);
  app.put("/api/web/apps/mcp-apps/view-admissions", readBody);
  app.post("/api/web/apps/mcp-apps/view-admissions/other", readBody);
  app.post("/api/web/audio/transcriptions", readBody);
  app.post("/api/web/chat-v2", readBody);
  app.put("/api/web/chat-v2", readBody);
  app.post("/api/web/chat-v2/other", readBody);
  return app;
}

const OVERSIZED = "x".repeat(DEFAULT_WEB_BODY_LIMIT + 1);

describe("webBodyLimit: plugin App context updates", () => {
  const contextPaths = [
    "/api/web/apps/plugin-instances/context",
    "/api/web/apps/plugin-instances/model/context",
  ];
  function contextApp() {
    const app = new Hono();
    app.use("/api/web/*", webBodyLimit());
    // Stands in for `mcpOperationRateLimit`, which parses the body.
    const parsed = vi.fn();
    app.use("/api/web/apps/plugin-instances/*", async (c, next) => {
      parsed(await c.req.text());
      await next();
    });
    app.post("/api/web/apps/plugin-instances/*", (c) => c.json({ ok: true }));
    return { app, parsed };
  }

  it.each(contextPaths)(
    "admits an update up to the policy ceiling: %s",
    async (path) => {
      const { app } = contextApp();
      const res = await app.request(path, {
        method: "POST",
        body: "x".repeat(PLUGIN_CONTEXT_WEB_BODY_LIMIT),
      });
      expect(res.status).toBe(200);
    },
  );

  it.each(contextPaths)(
    "refuses a larger one with a typed 413 before anything reads it: %s",
    async (path) => {
      const { app, parsed } = contextApp();
      const res = await app.request(path, {
        method: "POST",
        body: "x".repeat(PLUGIN_CONTEXT_WEB_BODY_LIMIT + 1),
      });
      expect(res.status).toBe(413);
      expect(await res.json()).toMatchObject({
        code: "PLUGIN_CONTEXT_TOO_LARGE",
      });
      expect(parsed).not.toHaveBeenCalled();
    },
  );

  it("keeps 1MB on the other instance routes", async () => {
    const { app } = contextApp();
    const res = await app.request("/api/web/apps/plugin-instances/context/read", {
      method: "POST",
      body: OVERSIZED,
    });
    expect(res.status).toBe(400);
  });
});

describe("webBodyLimit", () => {
  it("keeps the 1MiB limit on admission sibling paths and other methods", async () => {
    for (const [path, method] of [
      ["/api/web/apps/mcp-apps/view-admissions", "PUT"],
      ["/api/web/apps/mcp-apps/view-admissions/other", "POST"],
    ]) {
      const response = await buildApp().request(path, { method, body: OVERSIZED });
      expect(response.status, `${method} ${path}`).toBe(400);
      expect(await response.json()).toMatchObject({ message: "Request body exceeds 1MB limit" });
    }
  });

  it("caps ordinary /api/web routes at 1MB", async () => {
    const res = await buildApp().request("/api/web/other", {
      method: "POST",
      body: OVERSIZED,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("lets small bodies through", async () => {
    const res = await buildApp().request("/api/web/other", {
      method: "POST",
      body: JSON.stringify({ small: true }),
    });
    expect(res.status).toBe(200);
  });

  it("exempts POST to the computer upload route (it mounts its own cap)", async () => {
    const res = await buildApp().request("/api/web/computers/upload", {
      method: "POST",
      body: OVERSIZED,
    });
    expect(res.status).toBe(200);
  });

  it("exempts POST to the browser profile upload route (it enforces its own cap)", async () => {
    const res = await buildApp().request("/api/web/browser-profiles/upload", {
      method: "POST",
      body: OVERSIZED,
    });
    expect(res.status).toBe(200);
  });

  it("keeps the 1MB cap on the other browser profile routes and methods", async () => {
    for (const [path, method] of [
      ["/api/web/browser-profiles/upload", "PUT"],
      ["/api/web/browser-profiles/commit", "POST"],
    ]) {
      const res = await buildApp().request(path, {
        method,
        body: OVERSIZED,
      });
      expect(res.status, `${method} ${path}`).toBe(400);
    }
  });

  it("does NOT exempt non-POST methods on the upload path", async () => {
    const res = await buildApp().request("/api/web/computers/upload", {
      method: "PUT",
      body: OVERSIZED,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "VALIDATION_ERROR" });
  });

  // The audio carve-out had no coverage at all before MJ-002, which is part of
  // why it sat at 25MB — a number nothing asserted and nothing explained.
  it("admits an audio body up to the audio cap", async () => {
    // 8MB clears 180s of 16-bit 16kHz mono WAV (~7.3MB base64) — the shape a
    // non-browser API caller is most likely to send — so it must transcribe.
    // The browser's own opus recording is ~1.8MB and nowhere near this.
    const res = await buildApp().request("/api/web/audio/transcriptions", {
      method: "POST",
      body: "x".repeat(8 * 1024 * 1024),
    });
    expect(res.status).toBe(200);
  });

  it("rejects an audio body past the audio cap", async () => {
    const res = await buildApp().request("/api/web/audio/transcriptions", {
      method: "POST",
      body: "x".repeat(AUDIO_WEB_BODY_LIMIT + 1),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Audio transcription body exceeds 10MB limit",
    });
  });

  it("keeps the audio carve-out scoped to the audio path", async () => {
    // A body that audio would admit must still be refused elsewhere — the
    // carve-out must not widen to the rest of /api/web/*.
    const res = await buildApp().request("/api/web/other", {
      method: "POST",
      body: "x".repeat(2 * 1024 * 1024),
    });
    expect(res.status).toBe(400);
  });

  it("admits POST /api/web/chat-v2 bodies up to 5MB", async () => {
    const res = await buildApp().request("/api/web/chat-v2", {
      method: "POST",
      body: "x".repeat(2 * 1024 * 1024),
    });
    expect(res.status).toBe(200);
  });

  it("rejects POST /api/web/chat-v2 bodies past 5MB with typed 413", async () => {
    const res = await buildApp().request("/api/web/chat-v2", {
      method: "POST",
      body: "x".repeat(CHAT_V2_WEB_BODY_LIMIT + 1),
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({
      code: "request_body_too_large",
      limitBytes: CHAT_V2_WEB_BODY_LIMIT,
      isRetryable: false,
    });
  });

  it("keeps the 1MB cap on non-POST /api/web/chat-v2 and sibling paths", async () => {
    for (const [path, method] of [
      ["/api/web/chat-v2", "PUT"],
      ["/api/web/chat-v2/other", "POST"],
    ]) {
      const res = await buildApp().request(path, { method, body: OVERSIZED });
      expect(res.status, `${method} ${path}`).toBe(400);
      expect(await res.json()).toMatchObject({
        code: "VALIDATION_ERROR",
        message: "Request body exceeds 1MB limit",
      });
    }
  });
});

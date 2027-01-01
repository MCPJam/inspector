import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { WebClientService } from "../backend-connector-resolver.js";

const hoisted = vi.hoisted(() => ({ publicUrl: undefined as string | undefined }));

vi.mock("../../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../config.js")>()),
  HOSTED_MODE: true,
}));
vi.mock("../../../utils/inspector-public-url.js", () => ({
  configuredInspectorPublicUrl: () => hoisted.publicUrl,
}));
vi.mock("../../internal-backend.js", () => ({
  getInternalBackendConfig: () => ({
    convexUrl: "https://backend.example.test",
    serviceToken: "service-token",
  }),
}));

import {
  createHostedWebClientEnvironmentFactory,
  NO_ACTOR_MESSAGE,
  NO_SESSION_MESSAGE,
  PUBLIC_URL_MISSING_MESSAGE,
} from "../hosted-web-client-runtime.js";
import { managedTurnFailureResponse } from "../../chat-turn/managed-turn-error.js";

const service: WebClientService = {
  read: async () => undefined,
  apply: async () => undefined,
};

/** What `/api/web/chat-v2` answers when the turn's environment refuses. */
async function chatAnswerFor(turn: Parameters<NonNullable<ReturnType<typeof createHostedWebClientEnvironmentFactory>>>[0]) {
  const factory = createHostedWebClientEnvironmentFactory({ service, env: {} });
  const app = new Hono();
  app.post("/api/web/chat-v2", async (c) => {
    try {
      await factory?.(turn);
      return c.json({ ok: true });
    } catch (error) {
      return managedTurnFailureResponse(c, error, {});
    }
  });
  const response = await app.request("/api/web/chat-v2", { method: "POST" });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

const turn = {
  runtimeId: "claude-web" as const,
  projectId: "project-1",
  runId: "run-1",
  bearer: "Bearer person",
  actor: { actorUserId: "user-1" },
};

describe("a hosted web client turn the environment refuses", () => {
  it("says the Inspector has no public HTTPS address, with that message and a non-500 status", async () => {
    hoisted.publicUrl = "http://localhost:6274";
    const { status, body } = await chatAnswerFor(turn);
    expect(status).toBe(422);
    expect(body).toMatchObject({
      code: "FEATURE_NOT_SUPPORTED",
      message: PUBLIC_URL_MISSING_MESSAGE,
      details: { reason: "INSPECTOR_PUBLIC_URL_MISSING" },
    });
  });

  it("says a signed-out run has nobody to act as", async () => {
    hoisted.publicUrl = "https://inspector.example.test";
    const { status, body } = await chatAnswerFor({ ...turn, actor: undefined, bearer: undefined });
    expect(status).toBe(403);
    expect(body).toMatchObject({ code: "FORBIDDEN", message: NO_ACTOR_MESSAGE });
  });

  it("says a run without its MCPJam session can't open a hosted browser", async () => {
    hoisted.publicUrl = "https://inspector.example.test";
    const { status, body } = await chatAnswerFor({ ...turn, bearer: undefined });
    expect(status).toBe(403);
    expect(body).toMatchObject({ code: "FORBIDDEN", message: NO_SESSION_MESSAGE });
  });

  it("still hides an untyped failure behind the hosted generic sentence", async () => {
    hoisted.publicUrl = "https://inspector.example.test";
    const { status, body } = await chatAnswerFor({ ...turn, runtimeId: "not-web" as never });
    expect(status).toBe(500);
    expect(body.code).toBe("INTERNAL_ERROR");
    expect(String(body.message)).toMatch(/^An unexpected error occurred/);
  });
});

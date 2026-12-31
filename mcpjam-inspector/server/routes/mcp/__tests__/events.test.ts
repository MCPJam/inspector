/**
 * LOCAL `/api/mcp/events/*` against a REAL events MCP server (the SDK's
 * official-server fixture) through the real `MCPClientManager`, served on a
 * real socket so the fixture's webhook deliveries reach the development
 * receiver route exactly as they would on a desktop install.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { MCPClientManager } from "@mcpjam/sdk";
import { buildWebhookHeaders } from "@mcpjam/sdk/events";
import type { EventsFeedEntryView, EventsStreamFrame, EventsSubscriptionView } from "@/shared/events-api";
import {
  startEventsFixture,
  type EventsFixtureHandle,
} from "../../../../../sdk/tests/support/events-fixture.js";
import * as hostedInbox from "../../../services/events/conformance-receiver.js";
import { eventsConformanceBodySchema, executeHostedEventsConformance } from "../../shared/conformance-events.js";
import { executeLocalEventsConformance } from "../conformance-events.js";
import { openLocalConformanceReceiver } from "../../../services/events/local-conformance-receiver.js";
import eventsConformanceLocal from "../conformance-events.js";
import { createLocalEventsRouter } from "../events.js";
import { sessionAuthMiddleware } from "../../../middleware/session-auth.js";

vi.mock("../../../utils/conformance-events-rollout.js", () => ({
  resolveConformanceEventsRollout: async () => true,
}));

const SERVER_ID = "events-fixture";

let fixture: EventsFixtureHandle;
let manager: MCPClientManager;
let server: ServerType;
let base: string;
let posts = 0;

beforeAll(async () => {
  fixture = await startEventsFixture({ allowInsecureCallbacks: true, nextPollMs: 1000 });
  manager = new MCPClientManager();
  await manager.connectToServer(SERVER_ID, { url: fixture.url, timeout: 10_000 });

  const app = new Hono();
  app.use("*", async (c, next) => {
    c.mcpClientManager = manager;
    await next();
  });
  app.post("/api/mcp/events/test-emit", async c => {
    posts++;
    await fixture.emit("comment.created",{document_id:"post",comment_id:String(posts),text:"test"});
    return c.json({ok:true});
  });
  app.use("*", sessionAuthMiddleware);
  app.route("/api/mcp/conformance/events", eventsConformanceLocal);
  app.route(
    "/api/mcp/events",
    createLocalEventsRouter({
      publicOrigin: () => `${base}/api/mcp/events/hooks`,
      runtimeOptions: { pushOptions: { heartbeatIntervalMs: 60_000, maxBackoffMs: 200 } },
    }),
  );
  await new Promise<void>((resolve) => {
    server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await manager.disconnectAllServers().catch(() => {});
  await fixture.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

// The routes sit behind session auth like every `/api/mcp/*` route; tests
// present the process's session token like the browser does.
async function sessionToken(): Promise<string> {
  const { generateSessionToken, getSessionToken } = await import(
    "../../../services/session-token.js"
  );
  return getSessionToken() ?? generateSessionToken();
}

async function call(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const response = await fetch(`${base}/api/mcp/events${path}`, {
    method,
    headers: {
      "X-MCP-Session-Auth": `Bearer ${await sessionToken()}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: response.status, body: await response.json() };
}

async function feed(): Promise<any[]> {
  return (await call("GET", "/feed?after=0&limit=1000")).body.entries;
}

/** Open `/stream?<query>` and collect its frames as they are read. */
async function openStream(query: string) {
  const controller = new AbortController();
  const response = await fetch(
    `${base}/api/mcp/events/stream?${query}&_token=${await sessionToken()}`,
    { signal: controller.signal },
  );
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const frames: EventsStreamFrame[] = [];
  let buffer = "";
  const readUntil = async (predicate: () => boolean) => {
    while (!predicate()) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index: number;
      while ((index = buffer.indexOf("\n\n")) >= 0) {
        const chunk = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const data = chunk
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
          .join("");
        if (data) frames.push(JSON.parse(data));
      }
    }
  };
  return { response, frames, readUntil, close: () => controller.abort() };
}

describe("conformance on the local Events listener", () => {
  it.each(["local", "hosted"])("runs a separate POST per check in %s Inspector", async (runtime) => {
    const prefix = `${base}/api/mcp/events/hooks`;
    const target = {
      eventName: "comment.created", arguments: {document_id:"post"},
      trigger: { kind:"url", url:base + "/api/mcp/events/test-emit", headers:{Authorization:"secret-value"} },
    };
    const body = eventsConformanceBodySchema.parse({
      checkIds:["events-delivery-signature","events-delivery-content-type","events-poll-delivery"],
      checkInputs:{"events-delivery-signature":target,"events-delivery-content-type":target},
      publicOrigin:prefix, insecureLocalReceiver:true, waitForEventMs:1500,
    });
    expect(eventsConformanceBodySchema.safeParse({...body, targets:{}}).success).toBe(false);
    const before = posts;
    // Exercise the hosted runner with a loopback inbox in place of the deployed Worker.
    const configured = vi.spyOn(hostedInbox,"isHostedEventsConformanceReceiverConfigured").mockReturnValue(true);
    const factory = vi.spyOn(hostedInbox,"createHostedEventsConformanceReceiver").mockImplementation(() => ({
      ...openLocalConformanceReceiver(manager, SERVER_ID, prefix + "/" + SERVER_ID), inboxId:"test",
    }));
    try {
      const result = runtime === "local"
        ? await executeLocalEventsConformance({manager,serverId:SERVER_ID,body})
        : await executeHostedEventsConformance({serverConfig:{url:fixture.url},body,mcpFetch:fetch,triggerFetch:fetch});
      expect(posts - before).toBe(2);
      expect(result.triggers).toHaveLength(2);
      expect(result.outcome).toBe("passed");
      expect(result.checks[0]?.details?.missingInput).toBe("eventsEvent");
      expect(JSON.stringify(result)).not.toContain("secret-value");
      expect(result.byCheck?.["events-delivery-signature"]?.delivery?.eventId).toBeTruthy();
      expect(result.byCheck?.["events-delivery-content-type"]?.delivery?.eventId)
        .not.toEqual(result.byCheck?.["events-delivery-signature"]?.delivery?.eventId);
      expect(factory).toHaveBeenCalledTimes(runtime === "local" ? 0 : 1);
    } finally {
      configured.mockRestore();
      factory.mockRestore();
    }
  });

  it("lists events at the selected revision without changing the active session", async () => {
    const current = manager.getNegotiatedProtocolVersion(SERVER_ID);
    const result = await call("POST", "/list", {
      serverId: SERVER_ID,
      protocolVersion: "2025-11-25",
    });
    expect(result.status).toBe(200);
    expect(result.body.protocolVersion).toBe("2025-11-25");
    expect(manager.getNegotiatedProtocolVersion(SERVER_ID)).toBe(current);
  });

  it.each(["local", "hosted"])("respects a protocol pin in %s Events checks", async runtime => {
    const current = manager.getNegotiatedProtocolVersion(SERVER_ID);
    const body = eventsConformanceBodySchema.parse({
      protocolVersion: "2025-11-25", checkIds: ["events-capability-declared"],
      waitForEventMs: 150000,
    });
    const result = runtime === "local"
      ? await executeLocalEventsConformance({ manager, serverId: SERVER_ID, body })
      : await executeHostedEventsConformance({ serverConfig: { url: fixture.url }, body, mcpFetch: fetch, triggerFetch: fetch });
    expect(result.protocolVersion).toBe("2025-11-25");
    expect(manager.getNegotiatedProtocolVersion(SERVER_ID)).toBe(current);
  });

  it("requires HTTP consent on the local API", async () => {
    const response = await fetch(`${base}/api/mcp/conformance/events`, {
      method: "POST",
      headers: {
        "X-MCP-Session-Auth": `Bearer ${await sessionToken()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        serverId: SERVER_ID,
        publicOrigin: `${base}/api/mcp/events/hooks`,
        checkIds: ["events-delivery-signature"],
      }),
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("HTTP") });
  });

  it("keeps refusers, redirects and removed slots inside the run", async () => {
    const prefix = `${base}/api/mcp/events/hooks/${SERVER_ID}`;
    const rx = openLocalConformanceReceiver(manager, SERVER_ID, prefix);
    const allocate = (key: string) => rx.allocateSlot({ logicalSubscriptionId: key, idempotencyKey: key });
    try {
      const redirect = await allocate("redirect");
      const refuse = await allocate("refuse");
      await rx.redirect(redirect.slotId);
      await rx.refuseChallenge(refuse.slotId);
      const post = (url: string, body = "{}") => fetch(url, { method: "POST", redirect: "manual", body });
      const redirected = await post(redirect.callbackUrl);
      expect(redirected.status).toBe(307);
      const trap = redirected.headers.get("location")!;
      expect(trap.startsWith(prefix + "/i/")).toBe(true);
      expect((await post(trap)).status).toBe(200);
      expect(await rx.getRedirectHits(redirect.slotId)).toHaveLength(1);
      // A server that follows a 302 sends a GET.
      expect((await fetch(trap)).status).toBe(200);
      expect(await rx.getRedirectHits(redirect.slotId)).toHaveLength(2);
      expect((await fetch(refuse.callbackUrl)).status).toBe(404);
      expect(await rx.getRedirectHits(refuse.slotId)).toHaveLength(0);
      const refused = await post(refuse.callbackUrl, '{"type":"verification","challenge":"hello"}');
      expect(await refused.json()).toEqual({ challenge: "not-the-challenge" });
      expect((await post(refuse.callbackUrl, "x".repeat(262145))).status).toBe(413);
      expect(await rx.getRejections(refuse.slotId)).toContainEqual(
        expect.objectContaining({ reason: "body_too_large" }),
      );
      expect(await rx.getRejections(redirect.slotId)).toHaveLength(0);
      expect((await post(redirect.callbackUrl.replace(SERVER_ID, "other"))).status).toBe(404);
      await rx.removeSlot!(redirect.slotId);
      expect((await post(redirect.callbackUrl)).status).toBe(404);
      expect((await post(trap)).status).toBe(404);
    } finally {
      await rx.close();
    }
  });

  it("lets a check see a delivery that is too large, up to a limit", async () => {
    const prefix = `${base}/api/mcp/events/hooks/${SERVER_ID}`;
    const rx = openLocalConformanceReceiver(manager, SERVER_ID, prefix);
    const large = JSON.stringify({ eventId: "evt_1", data: { note: "x".repeat(300_000) } });
    const post = async (url: string, body: string) => (await fetch(url, { method: "POST", body })).status;
    try {
      const accepts = await rx.allocateSlot({ logicalSubscriptionId: "a", idempotencyKey: "a" });
      const asks = await rx.allocateSlot({ logicalSubscriptionId: "b", idempotencyKey: "b" });
      await rx.answerEvents!(asks.slotId, { status: 503 }, "every-event");
      expect(await post(accepts.callbackUrl, large)).toBe(413);
      expect(await rx.getObservations(accepts.slotId)).toEqual([
        expect.objectContaining({ bodyKind: "event", eventId: "evt_1", bodyBytes: large.length, status: 413 }),
      ]);
      expect(await post(asks.callbackUrl, large)).toBe(503);

      // Past the run's own limit nothing is read, and the refusal is noted.
      const declared = await new Promise<number | undefined>((resolve, reject) => {
        const request = http.request(accepts.callbackUrl, {
          method: "POST", headers: { "content-length": "5000000" },
        }, (response) => {
          resolve(response.statusCode);
          request.destroy();
        });
        request.on("error", reject);
        request.flushHeaders();
      });
      expect(declared).toBe(413);
      expect(await rx.getObservations(accepts.slotId)).toHaveLength(1);
      expect(await rx.getRejections(accepts.slotId)).toHaveLength(2);

      // A URL of no run of this server keeps the limit of a delivery.
      const wrongServer = accepts.callbackUrl.replace(`/hooks/${SERVER_ID}/`, "/hooks/other/");
      expect(await post(wrongServer, large)).toBe(413);
      expect(await rx.getRejections(accepts.slotId)).toHaveLength(2);
    } finally {
      await rx.close();
    }
  });

  it("answers a delivery with the status line, header and body the check set", async () => {
    const rx = openLocalConformanceReceiver(
      manager, SERVER_ID, `${base}/api/mcp/events/hooks/${SERVER_ID}`,
    );
    try {
      const slot = await rx.allocateSlot({ logicalSubscriptionId: "own", idempotencyKey: "own" });
      await rx.answerEvents!(slot.slotId, {
        status: 500,
        statusText: "own-status-line",
        headers: { "x-own": "own-header" },
        body: { error: "own-body" },
      }, "every-event");
      const response = await fetch(slot.callbackUrl, { method: "POST", body: '{"eventId":"evt_1"}' });
      expect(response.status).toBe(500);
      expect(response.statusText).toBe("own-status-line");
      expect(response.headers.get("x-own")).toBe("own-header");
      expect(await response.json()).toEqual({ error: "own-body" });
    } finally {
      await rx.close();
    }
  });

  it("isolates two runs from a live subscription, including cancellation and late callbacks", async () => {
    const document_id = "doc_shared";
    const eventName = "comment.created";
    const created = await call("POST", "/subscriptions", {
      serverId: SERVER_ID, eventName, arguments: { document_id }, mode: "webhook",
      host: null, overrides: ["insecure-local-receiver"],
    });
    const live = created.body.subscription;
    const current = () => fixture.subscriptions().filter((sub) => sub.arguments.document_id === document_id);
    await vi.waitFor(() => expect(current().filter(s => s.active)).toHaveLength(1));
    const liveUrl = current()[0]!.url;
    const run = (signal: AbortSignal) => executeLocalEventsConformance({
      serverId: SERVER_ID,
      manager,
      signal,
      body: {
        profile: "draft",
        publicOrigin: `${base}/api/mcp/events/hooks`,
        insecureLocalReceiver: true,
        checkIds: ["events-delivery-signature", "events-receiver-consent"],
        targets: { webhook: { eventName, arguments: { document_id }, trigger: { kind: "wait" } } },
        waitForEventMs: 5_000,
      },
    });
    const first = new AbortController();
    const second = new AbortController();
    const cancelled = run(first.signal);
    const completed = run(second.signal);
    try {
      await vi.waitFor(() => expect(current().filter(s => s.active)).toHaveLength(3), { timeout: 3000 });
      const callbacks = current().map(s => s.url).filter(url => url !== liveUrl);
      expect(new Set(callbacks).size).toBe(2);
      first.abort();
      expect((await cancelled).cancelled).toBe(true);
      expect(current()).toHaveLength(2);
      await fixture.emit(eventName, { document_id, comment_id: "only_one", text: "hey" });
      const result = await completed;
      expect(result.checks.map(c => c.status)).toEqual(["passed", "passed"]);
      expect(current().map(s => s.url)).toEqual([liveUrl]);
      for (const url of callbacks) {
        expect((await fetch(url, { method: "POST", body: "{}" })).status).toBe(404);
      }
      const entries = (await feed()).filter(entry => entry.eventId === result.deliveries?.webhook?.eventId);
      expect(entries.map(entry => entry.logicalSubscriptionId)).toEqual([live.id]);
    } finally {
      first.abort();
      second.abort();
      await Promise.allSettled([cancelled, completed]);
      await call("POST", `/subscriptions/${live.id}/state`, { desiredState: "paused" });
    }
  }, 12000);
});

describe("local events routes", () => {
  it("requires a session everywhere except the development receiver", async () => {
    const unauthenticated = await fetch(`${base}/api/mcp/events/feed`);
    expect(unauthenticated.status).toBe(401);
    const hook = await fetch(`${base}/api/mcp/events/hooks/events-fixture/i/nope/s/nope`, {
      method: "POST",
      body: "{}",
    });
    // Reached the route (no session needed) and was refused by the inbox.
    expect(hook.status).toBe(404);
    expect(await hook.json()).toEqual({ error: "unknown_slot" });
    const oldHook = await fetch(`${base}/api/mcp/events/hooks/i/nope/s/nope`, {
      method: "POST",
      body: "{}",
    });
    expect(oldHook.status).toBe(404);
  });

  it("reports support and lists descriptors", async () => {
    const support = await call("POST", "/support", { serverId: SERVER_ID });
    expect(support.status).toBe(200);
    expect(support.body.support).toMatchObject({ handshakeObserved: true, declared: true });
    expect(support.body.rawCapabilities).toHaveProperty("events");

    const list = await call("POST", "/list", { serverId: SERVER_ID });
    expect(list.status).toBe(200);
    expect(list.body.events.map((event: { name: string }) => event.name)).toEqual([
      "comment.created",
      "build.failed",
    ]);
    expect(list.body.support.declared).toBe(true);
  });

  it("polls once without creating a subscription", async () => {
    const first = await call("POST", "/poll", {
      serverId: SERVER_ID,
      name: "build.failed",
      arguments: {},
      cursor: null,
    });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ events: [] });
    expect(typeof first.body.cursor).toBe("string");
  });

  it("maps a classified events error to EVENTS_RPC_ERROR", async () => {
    const response = await call("POST", "/poll", {
      serverId: SERVER_ID,
      name: "no.such.event",
      arguments: {},
      cursor: null,
    });
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      code: "EVENTS_RPC_ERROR",
      details: { kind: "NotFound", rpcCode: -32011 },
    });
  });

  it("creates a poll subscription whose events reach the feed", async () => {
    const created = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "build.failed",
      arguments: { branch: "main" },
      mode: "poll",
      host: null,
    });
    expect(created.status).toBe(200);
    const id = created.body.subscription.id;
    expect(created.body.subscription).toMatchObject({ locality: "local", mode: "poll" });
    // Idempotent: the same live subscription again.
    const again = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "build.failed",
      arguments: { branch: "main" },
      mode: "poll",
      host: null,
    });
    expect(again.body.subscription.id).toBe(id);

    await vi.waitFor(
      async () => {
        const list = await call("GET", `/subscriptions?serverId=${SERVER_ID}`);
        expect(list.body.subscriptions.find((s: any) => s.id === id).observedState).toBe("active");
      },
      { timeout: 5_000 },
    );
    await fixture.emit("build.failed", { branch: "main", buildId: "b1" });
    await vi.waitFor(
      async () => {
        const entries = await feed();
        expect(
          entries.find((entry) => entry.logicalSubscriptionId === id && entry.data?.buildId === "b1"),
        ).toMatchObject({ origin: "poll", namespace: "live", kind: "event" });
      },
      { timeout: 6_000, interval: 100 },
    );

    const paused = await call("POST", `/subscriptions/${id}/state`, { desiredState: "paused" });
    expect(paused.body.subscription.desiredState).toBe("paused");
    expect(paused.body.subscription.generation).toBe(2);
    await vi.waitFor(async () => {
      const rows = (await call("GET", "/subscriptions")).body.subscriptions;
      expect(rows.find((row: EventsSubscriptionView) => row.id === id).observedState).toBe("paused");
    });
    await fixture.emit("build.failed", { branch: "main", buildId: "first-resumed" });
    const resumed = await call("POST", `/subscriptions/${id}/state`, { desiredState: "active" });
    expect(resumed.body.subscription.observedState).toBe("pending");
    await vi.waitFor(async () => {
      expect((await feed()).filter((entry) =>
        entry.logicalSubscriptionId === id && entry.data?.buildId === "first-resumed",
      )).toHaveLength(1);
    }, { timeout: 6000 });
  });

  it("accepts every registered profile id, the historical ChatGPT one included", async () => {
    for (const profile of ["chatgpt@2026-11-05", "chatgpt@2026-09-30"]) {
      const created = await call("POST", "/subscriptions", {
        serverId: SERVER_ID,
        eventName: "build.failed",
        arguments: { branch: profile },
        mode: "poll",
        host: null,
        profile,
      });
      expect(created.status).toBe(200);
      expect(created.body.subscription.profile).toBe(profile);
    }
    const unknown = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "build.failed",
      arguments: { branch: "unknown" },
      mode: "poll",
      host: null,
      profile: "chatgpt@1999-01-01",
    });
    expect(unknown.status).toBe(400);
  });

  it("refuses a subscription that names no client, never defaulting one", async () => {
    const missing = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "build.failed",
      arguments: {},
      mode: "poll",
    });
    expect(missing.status).toBe(400);
    expect(missing.body).toMatchObject({
      code: "EVENTS_HOST_REQUIRED",
      message: "Choose the client to subscribe as, or MCPJam (built-in).",
    });
    const unreadable = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "build.failed",
      arguments: {},
      mode: "poll",
      host: { id: "host_1", name: "ChatGPT", eventDeliveryModes: ["sse"] },
    });
    expect(unreadable.status).toBe(400);
    expect(unreadable.body.code).toBe("EVENTS_HOST_REQUIRED");
  });

  it("refuses a mode the client doesn't receive, as the Subscribe button would", async () => {
    const chatgpt = {
      id: "host_1",
      name: "ChatGPT",
      eventDeliveryModes: ["webhook"],
    };
    const refused = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "build.failed",
      arguments: { branch: "refused" },
      mode: "poll",
      host: chatgpt,
    });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({
      code: "EVENTS_MODE_UNSUPPORTED",
      message:
        "ChatGPT doesn't receive events by poll. Turn it on in the client's Events tab, or pick another client.",
    });
    const none = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "build.failed",
      arguments: { branch: "none" },
      mode: "poll",
      host: { id: "host_2", name: "Claude", eventDeliveryModes: [] },
    });
    expect(none.status).toBe(400);
    expect(none.body.message).toBe(
      "Claude doesn't receive events. Turn on a delivery mode in the client's Events tab, or pick another client.",
    );
  });

  it("creates independent subscriptions for two clients and reuses a retry", async () => {
    const mcpjam = {
      id: "host_1",
      name: "Team MCPJam",
      eventDeliveryModes: ["poll", "push", "webhook"],
    };
    const created = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "build.failed",
      arguments: { branch: "hosts" },
      mode: "poll",
      host: mcpjam,
    });
    expect(created.status).toBe(200);
    expect(created.body.subscription.host).toEqual({
      id: "host_1",
      name: "Team MCPJam",
    });
    expect(created.body.subscription).not.toHaveProperty("profile");
    const again = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "build.failed",
      arguments: { branch: "hosts" },
      mode: "poll",
      host: null,
    });
    expect(again.status).toBe(200);
    expect(again.body.subscription.id).not.toBe(created.body.subscription.id);
    const retry = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "build.failed",
      arguments: { branch: "hosts" },
      mode: "poll",
      host: mcpjam,
    });
    expect(retry.body.subscription.id).toBe(created.body.subscription.id);
    for (const subscription of [created.body.subscription, again.body.subscription]) {
      const simulated = await call("POST", "/simulate", {
        subscriptionId: subscription.id,
        event: { data: { branch: "hosts" } },
      });
      expect(simulated.body.entry.logicalSubscriptionId).toBe(subscription.id);
    }
  });

  it("simulates into the simulation namespace", async () => {
    const created = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "build.failed",
      arguments: { branch: "sim" },
      mode: "poll",
      host: null,
    });
    const simulated = await call("POST", "/simulate", {
      subscriptionId: created.body.subscription.id,
      event: { data: { branch: "sim", buildId: "s1" } },
    });
    expect(simulated.status).toBe(200);
    expect(simulated.body.entry).toMatchObject({
      origin: "simulation",
      namespace: "simulation",
      name: "build.failed",
      data: { branch: "sim", buildId: "s1" },
    });
    const missing = await call("POST", "/simulate", {
      subscriptionId: "esub_missing",
      event: { data: {} },
    });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("EVENTS_NOT_FOUND");
  });

  it("refuses a local webhook unless the insecure receiver is acknowledged", async () => {
    const refused = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "comment.created",
      arguments: { document_id: "doc_x" },
      mode: "webhook",
      host: null,
    });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe("EVENTS_UNAVAILABLE");
  });

  it("registers a webhook through the local receiver and journals deliveries end to end", async () => {
    const created = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "comment.created",
      arguments: { document_id: "doc_w" },
      mode: "webhook",
      host: null,
      overrides: ["insecure-local-receiver"],
    });
    expect(created.status).toBe(200);
    const id = created.body.subscription.id;
    expect(created.body.subscription.overrides).toEqual(["insecure-local-receiver"]);

    let subscription: any;
    await vi.waitFor(
      async () => {
        const list = await call("GET", "/subscriptions");
        subscription = list.body.subscriptions.find((s: any) => s.id === id);
        expect(subscription.observedState).toBe("active");
      },
      { timeout: 5_000 },
    );
    // Plain http on the inspector's own port, under the hooks route.
    expect(subscription.callbackUrl).toMatch(
      new RegExp(`^${base}/api/mcp/events/hooks/${SERVER_ID}/i/[a-z2-7]+/s/[a-z2-7]+$`),
    );
    expect(subscription.callbackVerifiedAt).toEqual(expect.any(Number));
    expect(JSON.stringify(subscription)).not.toMatch(/whsec_/);
    expect(fixture.received).toContainEqual(expect.objectContaining({
      method: "events/subscribe",
      params: expect.objectContaining({
        delivery: expect.objectContaining({ url: subscription.callbackUrl }),
        ttlMs: 600_000,
      }),
    }));

    const wrongServer = subscription.callbackUrl.replace(`/hooks/${SERVER_ID}/`, "/hooks/other-server/");
    const wrong = await fetch(wrongServer, { method: "POST", body: "{}" });
    expect(wrong.status).toBe(404);
    expect(await wrong.json()).toEqual({ error: "unknown_slot" });
    // The fixture verified the receiver through the challenge.
    expect(
      fixture.subscriptions().find((row) => row.url === subscription.callbackUrl),
    ).toMatchObject({ verified: true, active: true });

    await fixture.emit("comment.created", { document_id: "doc_w", comment_id: "w1", text: "hey" });
    await vi.waitFor(
      async () => {
        const entries = await feed();
        expect(
          entries.find((entry) => entry.logicalSubscriptionId === id && entry.kind === "event"),
        ).toMatchObject({
          origin: "webhook",
          eventId: expect.any(String),
          data: { document_id: "doc_w", comment_id: "w1", text: "hey" },
        });
      },
      { timeout: 5_000 },
    );

    // A forged delivery to the same slot is refused and never journalled.
    const forged = await fetch(subscription.callbackUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(await buildWebhookHeaders({
          secrets: [`whsec_${Buffer.alloc(32, 7).toString("base64")}`],
          webhookId: "evt_forged",
          subscriptionId: "sub_forged",
          timestampSeconds: Math.floor(Date.now() / 1000),
          body: '{"eventId":"evt_forged"}',
        })),
      },
      body: '{"eventId":"evt_forged"}',
    });
    expect(forged.status).toBe(401);
    expect((await feed()).some((entry) => entry.eventId === "evt_forged")).toBe(false);

    const rotated = await call("POST", `/subscriptions/${id}/rotate`);
    expect(rotated.status).toBe(200);
  });

  it.each(["Subscribe", "Resume", "ResumeThenPause"])("%s replaces a terminated webhook in place", async (action) => {
    const document_id = "restart_" + action;
    const request = {
      serverId: SERVER_ID,
      eventName: "comment.created",
      arguments: { document_id },
      mode: "webhook",
      host: null,
      overrides: ["insecure-local-receiver"],
    };
    const { id } = (await call("POST", "/subscriptions", request)).body.subscription;
    const current = async (): Promise<EventsSubscriptionView> =>
      (await call("GET", "/subscriptions")).body.subscriptions.find(
        (row: EventsSubscriptionView) => row.id === id,
      );
    await vi.waitFor(async () => expect((await current()).observedState).toBe("active"));
    const before = await current();
    const old = fixture.subscriptions().find((row) => row.url === before.callbackUrl)!;
    await fixture.sendControl(old.id, {
      type: "terminated",
      error: { code: -32012, message: "Forbidden" },
    });
    expect((await current()).observedState).toBe("terminated");
    if (action === "ResumeThenPause") {
      const subscribe = manager.subscribeServerEvents.bind(manager);
      let cursor: string | null | undefined;
      const spy = vi.spyOn(manager, "subscribeServerEvents").mockImplementationOnce(async (...args) => {
        const result = await subscribe(...args);
        cursor = result.cursor;
        await call("POST", `/subscriptions/${id}/state`, { desiredState: "paused" });
        return result;
      });
      try {
        await call("POST", `/subscriptions/${id}/state`, { desiredState: "active" });
        await vi.waitFor(async () => expect((await current()).observedState).toBe("paused"));
        expect(fixture.subscriptions().some((row) => row.arguments.document_id === document_id)).toBe(false);
        await call("POST", `/subscriptions/${id}/state`, { desiredState: "active" });
        await vi.waitFor(async () => expect((await current()).observedState).toBe("active"));
        expect(spy.mock.calls[1][1].cursor).toEqual(expect.any(String));
        expect(spy.mock.calls[1][1].cursor).toBe(cursor);
      } finally {
        spy.mockRestore();
      }
      return;
    }
    const restart = action === "Subscribe"
      ? await call("POST", "/subscriptions", request)
      : await call("POST", `/subscriptions/${id}/state`, { desiredState: "active" });
    expect(restart.body.subscription).toMatchObject({ id, observedState: "pending" });
    expect(restart.body.subscription).not.toHaveProperty("serverSubscriptionId");
    expect(restart.body.subscription).not.toHaveProperty("callbackVerifiedAt");
    await vi.waitFor(async () => expect((await current()).observedState).toBe("active"));
    const after = await current();
    expect(after.callbackUrl).not.toBe(old.url);
    expect(after.serverSubscriptionId).not.toBe(old.id);
    expect(after.callbackVerifiedAt).toEqual(expect.any(Number));
    const body = JSON.stringify({
      eventId: "late_" + action, name: request.eventName,
      timestamp: new Date().toISOString(), data: { document_id },
    });
    const headers = await buildWebhookHeaders({
      secrets: old.secrets, webhookId: "late_" + action, body,
      subscriptionId: old.id, timestampSeconds: Math.floor(Date.now() / 1000),
    });
    expect((await fetch(old.url, { method: "POST", body, headers })).status).toBe(410);
    await fixture.emit(request.eventName, { document_id, comment_id: "new", text: "ok" });
    const entries = (await feed()).filter((entry) => entry.logicalSubscriptionId === id);
    expect(entries.map((entry) => entry.kind)).toEqual(["terminated", "event"]);
    expect(entries[1].serverSubscriptionId).toBe(after.serverSubscriptionId);
  });

  it("validates custom URLs and pins a live subscription to its receiver", async () => {
    const request = {
      serverId: SERVER_ID,
      eventName: "comment.created",
      arguments: { document_id: "doc_custom" },
      mode: "webhook",
      host: null,
    };
    const invalid = await call("POST", "/subscriptions", {
      ...request,
      receiver: { kind: "custom", baseUrl: "https://user:pass@example.com/hooks" },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.message).toBe("Remove the credentials from the callback URL.");

    const custom = {
      kind: "custom",
      baseUrl: `${base}/api/mcp/events/hooks/`,
    };
    const created = await call("POST", "/subscriptions", {
      ...request,
      receiver: custom,
      overrides: ["insecure-local-receiver"],
      ttlMs: null,
    });
    expect(created.status).toBe(200);
    const id = created.body.subscription.id;
    await vi.waitFor(async () => {
      const list = await call("GET", "/subscriptions");
      const subscription = list.body.subscriptions.find((row: { id: string }) => row.id === id);
      expect(subscription).toMatchObject({
        observedState: "active",
        callbackVerifiedAt: expect.any(Number),
      });
    });
    expect(fixture.received).toContainEqual(expect.objectContaining({
      method: "events/subscribe",
      params: expect.objectContaining({ ttlMs: null }),
    }));

    const conflict = await call("POST", "/subscriptions", { ...request, receiver: { kind: "local" } });
    expect(conflict.status).toBe(409);
    expect(conflict.body.code).toBe("EVENTS_CONFLICT");
    const replay = await call("POST", "/subscriptions", {
      ...request,
      receiver: { ...custom, baseUrl: custom.baseUrl.slice(0, -1) },
      overrides: ["insecure-local-receiver"],
    });
    expect(replay.body.subscription.id).toBe(id);
    await call("POST", `/subscriptions/${id}/state`, { desiredState: "removed" });
  });

  it("routes a server named like a URL dot segment without confusing similarly named servers", async () => {
    const serverId = "..";
    await manager.connectToServer(serverId, { url: fixture.url });
    try {
      const created = await call("POST", "/subscriptions", {
        serverId,
        eventName: "comment.created",
        arguments: { document_id: "doc_dot" },
        mode: "webhook",
        host: null,
        overrides: ["insecure-local-receiver"],
      });
      expect(created.status).toBe(200);
      const id = created.body.subscription.id;
      await vi.waitFor(async () => {
        const list = await call("GET", "/subscriptions");
        const subscription = list.body.subscriptions.find((row: { id: string }) => row.id === id);
        expect(subscription).toMatchObject({
          callbackUrl: expect.stringContaining("/hooks/~../i/"),
          callbackVerifiedAt: expect.any(Number),
        });
      });
      await call("POST", `/subscriptions/${id}/state`, { desiredState: "removed" });
    } finally {
      await manager.disconnectServer(serverId);
    }
  });

  it.each([
    {
      serverId: "beta-auth",
      options: { acceptedTokens: ["fixture-token"] },
      error: { kind: "callback_auth_required", retryable: false },
    },
    {
      serverId: "beta-tls",
      options: {
        deliveryFetch: async () => {
          throw new TypeError("fetch failed", { cause: { code: "DEPTH_ZERO_SELF_SIGNED_CERT" } });
        },
      },
      error: { kind: "callback_tls_error", retryable: true },
    },
  ])("preserves classified subscribe refusals from $serverId", async ({ serverId, options, error }) => {
    const beta = await startEventsFixture({ beta: true, ...options });
    try {
      await manager.connectToServer(serverId, { url: beta.url });
      const created = await call("POST", "/subscriptions", {
        serverId,
        eventName: "comment.created",
        arguments: { document_id: serverId },
        mode: "webhook",
        host: null,
        receiver: { kind: "custom", baseUrl: "https://localhost:9443/hooks" },
      });
      expect(created.status).toBe(200);
      const id = created.body.subscription.id;
      await vi.waitFor(async () => {
        const list = await call("GET", "/subscriptions");
        const subscription = list.body.subscriptions.find((row: { id: string }) => row.id === id);
        expect(subscription?.lastError).toMatchObject(error);
      });
      await call("POST", `/subscriptions/${id}/state`, { desiredState: "removed" });
    } finally {
      await manager.disconnectServer(serverId);
      await beta.close();
    }
  });

  it("delivers push events and replays from the saved cursor after termination", async () => {
    const created = await call("POST", "/subscriptions", {
      serverId: SERVER_ID,
      eventName: "comment.created",
      arguments: { document_id: "doc_p" },
      mode: "push",
      host: null,
    });
    expect(created.status).toBe(200);
    const id = created.body.subscription.id;
    await vi.waitFor(() => expect(fixture.openStreams()).toBeGreaterThanOrEqual(1), {
      timeout: 5_000,
    });
    await fixture.emit("comment.created", { document_id: "doc_p", comment_id: "p1", text: "pushed" });
    await vi.waitFor(
      async () => {
        const entries = await feed();
        expect(
          entries.find((entry) => entry.logicalSubscriptionId === id && entry.kind === "event"),
        ).toMatchObject({ origin: "push", data: { comment_id: "p1" } });
      },
      { timeout: 5_000 },
    );
    await fixture.terminateStreams();
    await vi.waitFor(() => expect(fixture.openStreams()).toBe(0));
    await fixture.emit("comment.created", { document_id: "doc_p", comment_id: "p2", text: "missed" });
    await call("POST", `/subscriptions/${id}/state`, { desiredState: "active" });
    await vi.waitFor(async () => {
      const events = (await feed()).filter((entry) => entry.logicalSubscriptionId === id && entry.kind === "event");
      expect(events).toContainEqual(expect.objectContaining({ data: expect.objectContaining({ comment_id: "p2" }) }));
    });
    await call("POST", `/subscriptions/${id}/state`, { desiredState: "removed" });
    await vi.waitFor(() => expect(fixture.openStreams()).toBe(0), { timeout: 5_000 });
  });

  it("streams a snapshot, the backlog, then live frames", async () => {
    const { response, frames, readUntil, close } = await openStream("after=0");
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    await readUntil(() => frames.length >= 1);
    expect(frames[0]).toMatchObject({ type: "snapshot", subscriptions: expect.any(Array) });
    const snapshot = frames[0] as Extract<EventsStreamFrame, { type: "snapshot" }>;
    expect(snapshot.nextAfter).toBeGreaterThan(0);
    await readUntil(() => frames.filter((f) => f.type === "entry").length >= snapshot.nextAfter);

    const target = snapshot.subscriptions.find((s) => s.mode === "poll")!;
    await call("POST", "/simulate", {
      subscriptionId: target.id,
      event: { eventId: "sim_live_1", data: { branch: "sim", buildId: "live" } },
    });
    await readUntil(() =>
      frames.some((f) => f.type === "entry" && f.entry.eventId === "sim_live_1"),
    );
    close();
  });

  // After the unscoped stream test: that one expects every journal entry in
  // the default project's backlog.
  it("scopes subscriptions, the feed and the stream to the project", async () => {
    const create = async (projectId: string) =>
      (
        await call("POST", "/subscriptions", {
          projectId,
          serverId: SERVER_ID,
          eventName: "build.failed",
          arguments: { branch: "scoped" },
          mode: "poll",
          host: null,
        })
      ).body.subscription;
    const a = await create("proj_a");
    const b = await create("proj_b");
    // The same subscription in another project is another subscription.
    expect(b.id).not.toBe(a.id);
    const simulate = (subscriptionId: string, buildId: string) =>
      call("POST", "/simulate", {
        subscriptionId,
        event: { data: { branch: "scoped", buildId } },
      });
    await simulate(a.id, "a1");
    await simulate(b.id, "b1");
    await simulate(a.id, "a2");
    await simulate(b.id, "b2");
    const buildIds = (entries: EventsFeedEntryView[]) =>
      entries.filter((entry) => entry.kind === "event").map((entry) => entry.data?.buildId);

    // The stream: project B's snapshot and backlog, then only its live frames.
    const { frames, readUntil, close } = await openStream("after=0&projectId=proj_b");
    const streamed = () =>
      buildIds(frames.flatMap((frame) => (frame.type === "entry" ? [frame.entry] : [])));
    await readUntil(() => streamed().includes("b2"));
    const snapshot = frames[0] as Extract<EventsStreamFrame, { type: "snapshot" }>;
    expect(snapshot.type).toBe("snapshot");
    expect(snapshot.subscriptions.map((s) => s.id)).toEqual([b.id]);
    await simulate(a.id, "a3");
    // Removing A tells project A's listeners only.
    await call("POST", `/subscriptions/${a.id}/state`, { desiredState: "removed" });
    await simulate(b.id, "b3");
    await readUntil(() => streamed().includes("b3"));
    close();
    expect(streamed()).toEqual(["b1", "b2", "b3"]);
    expect(
      frames.some((frame) => frame.type === "subscription" && frame.subscription.id === a.id),
    ).toBe(false);

    // The feed: A's occurrences stay in A after its removal, and nowhere else.
    const feedOf = async (projectId: string, after = 0, limit = 1000) =>
      (await call("GET", `/feed?after=${after}&limit=${limit}&projectId=${projectId}`)).body;
    expect(buildIds((await feedOf("proj_a")).entries)).toEqual(["a1", "a2", "a3"]);
    expect(buildIds((await feedOf("proj_b")).entries)).toEqual(["b1", "b2", "b3"]);
    const unscoped = await feed();
    expect(unscoped.some((entry) => [a.id, b.id].includes(entry.logicalSubscriptionId))).toBe(false);
    // A full page resumes after its last entry; a short one reaches the head.
    const first = await feedOf("proj_b", 0, 1);
    expect(buildIds(first.entries)).toEqual(["b1"]);
    expect(first.nextAfter).toBe(first.entries[0].seq);
    const rest = await feedOf("proj_b", first.nextAfter, 2);
    expect(buildIds(rest.entries)).toEqual(["b2", "b3"]);
    expect((await feedOf("proj_b", rest.nextAfter)).entries).toEqual([]);

    // The registry: each project lists its own, the removed one included.
    const listed = async (query: string): Promise<string[]> =>
      (await call("GET", `/subscriptions?serverId=${SERVER_ID}${query}`)).body.subscriptions.map(
        (s: { id: string }) => s.id,
      );
    expect(await listed("&projectId=proj_a")).toEqual([a.id]);
    expect(await listed("&projectId=proj_b")).toEqual([b.id]);
    const defaults = await listed("");
    expect(defaults).not.toContain(a.id);
    expect(defaults).not.toContain(b.id);
    await call("POST", `/subscriptions/${b.id}/state`, { desiredState: "removed" });
  });

  // LAST: it wipes the connection's capability capture.
  it("answers list for an undeclared server with 200 and refuses poll", async () => {
    // Earlier tests leave poll subscriptions running. Clearing the capture stops
    // their next poll, but one already on its way would still land after `before`.
    // Remove them all; "removed" means the subscription's last poll is answered.
    const livePolls = async (): Promise<EventsSubscriptionView[]> => {
      const lists = await Promise.all(
        ["", "&projectId=proj_a", "&projectId=proj_b"].map((scope) =>
          call("GET", `/subscriptions?serverId=${SERVER_ID}${scope}`),
        ),
      );
      return lists
        .flatMap((list): EventsSubscriptionView[] => list.body.subscriptions)
        .filter((row) => row.mode === "poll" && row.observedState !== "removed");
    };
    for (const { id } of await livePolls()) {
      await call("POST", `/subscriptions/${id}/state`, { desiredState: "removed" });
    }
    await vi.waitFor(async () => expect(await livePolls()).toEqual([]), { timeout: 5_000 });

    (manager as unknown as { eventsCapabilityCapture: { clear(id: string): void } })
      .eventsCapabilityCapture.clear(SERVER_ID);
    const before = fixture.received.length;
    const list = await call("POST", "/list", { serverId: SERVER_ID });
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ events: [], support: { declared: false } });
    const poll = await call("POST", "/poll", {
      serverId: SERVER_ID,
      name: "build.failed",
      arguments: { branch: "undeclared" },
      cursor: null,
    });
    expect(poll.status).toBe(400);
    expect(poll.body.code).toBe("EVENTS_UNDECLARED");
    // Neither reached the wire. A poll an earlier test left on its way still can.
    expect(fixture.received.slice(before).filter((row) =>
      row.method === "events/list" || JSON.stringify(row).includes("undeclared"),
    )).toEqual([]);
  });
});

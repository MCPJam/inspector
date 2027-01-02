import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { startEventsConformanceReceiver } from "../../src/events-conformance/receiver.js";
import { MCPClientManager } from "../../src/mcp-client-manager/index.js";
import {
  FIXTURE_EMIT_TOOL,
  FIXTURE_EVENT_NAME,
  FixtureEventsHub,
  type FixtureEventsOptions,
} from "./dual-era-events.js";
import { createFixtureHandler } from "./dual-era-fixture.js";
import { mintTestCertificate, trustingFetch } from "./events-tls.js";

/**
 * The dual-era fixture's switch URLs and its webhook delivery, driven by the
 * real `MCPClientManager` and the receiver the conformance checks deliver to.
 */
describe("dual-era fixture Events switches and webhooks", () => {
  const certificate = mintTestCertificate();
  const target = { name: FIXTURE_EVENT_NAME, arguments: {} };
  const patience = { timeout: 8_000 };
  const secret = `whsec_${Buffer.alloc(32, 7).toString("base64")}`;
  const closers: Array<() => Promise<void>> = [];
  let base = "";

  async function serve(options: FixtureEventsOptions = {}) {
    const hub = new FixtureEventsHub({
      deliveryFetch: trustingFetch(certificate),
      autoEmitMs: 40,
      retryDelaysMs: [50, 50],
      ...options,
    });
    const server = http.createServer(
      toNodeHandler(createFixtureHandler({ events: hub }))
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    closers.push(async () => {
      hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
  }

  async function connect(query = "") {
    const manager = new MCPClientManager();
    closers.push(() => manager.disconnectAllServers().catch(() => {}));
    await manager.connectToServer("fixture", {
      url: `${base}${query}`,
      mcpProtocolVersion: "2026-07-28",
      timeout: 10_000,
    });
    return manager;
  }

  /**
   * An https endpoint that answers the challenge, then answers the first
   * attempt of each event with the next of `firstAnswers` and everything else
   * with 200.
   */
  async function scriptedEndpoint(firstAnswers: number[]) {
    const posts: Array<{ webhookId: string; eventId: string; status: number }> =
      [];
    const server = https.createServer(certificate, (request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          type?: string;
          challenge?: string;
          eventId?: string;
        };
        if (parsed.type === "verification") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ challenge: parsed.challenge }));
          return;
        }
        const eventId = String(parsed.eventId);
        const seen = posts.some((post) => post.eventId === eventId);
        const status = seen ? 200 : (firstAnswers.shift() ?? 200);
        posts.push({
          webhookId: String(request.headers["webhook-id"]),
          eventId,
          status,
        });
        response.writeHead(status).end();
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        })
    );
    const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
    return { url, posts };
  }

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
  });

  it("refuses a switch it does not know, and a key given twice", async () => {
    await serve();
    for (const query of [
      "?eventsCaller=nobody",
      "?nope=1",
      "?off=events&off=events",
    ]) {
      const response = await fetch(`${base}${query}`, {
        method: "POST",
        body: "{}",
      });
      expect(response.status, query).toBe(400);
    }
  });

  it("serves no Events with off=events, and a failing list with error=events/list", async () => {
    await serve();
    const off = await connect("?off=events");
    expect((await off.ensureEventsSupport("fixture")).declared).toBe(false);
    // The client reports the HTTP error; the server's JSON-RPC error is in it.
    await expect(
      off.listServerEvents("fixture", undefined, { allowUndeclared: true })
    ).rejects.toThrow(/"code":-32601/);

    const failing = await connect("?error=events/list");
    expect((await failing.ensureEventsSupport("fixture")).beta).toBe(true);
    await expect(failing.listServerEvents("fixture")).rejects.toMatchObject({
      code: -32603,
    });
    await expect(
      failing.pollServerEvents("fixture", { ...target, cursor: null })
    ).resolves.toMatchObject({ truncated: false });
  });

  it("refuses webhook calls from a caller that is not signed in", async () => {
    await serve();
    const manager = await connect();
    const delivery = { url: "https://127.0.0.1:9/hook", secret };
    await expect(
      manager.subscribeServerEvents("fixture", {
        ...target,
        delivery,
        cursor: null,
      })
    ).rejects.toMatchObject({ code: -32024 });
    await expect(
      manager.probeServerEvents("fixture", "events/unsubscribe", {
        ...target,
        delivery: { url: delivery.url },
      })
    ).rejects.toMatchObject({ code: -32024 });
  });

  it("refuses an http callback and a malformed secret", async () => {
    await serve();
    const manager = await connect("?eventsCaller=trusted");
    const subscribe = (delivery: { url: string; secret: string }) =>
      manager.subscribeServerEvents("fixture", {
        ...target,
        delivery,
        cursor: null,
      });
    const url = "https://127.0.0.1:9/hook";
    for (const delivery of [
      { url: "http://127.0.0.1:9/hook", secret },
      { url, secret: secret.slice("whsec_".length) },
      { url, secret: "whsec_not base64!" },
      { url, secret: `whsec_${Buffer.alloc(23).toString("base64")}` },
      { url, secret: `whsec_${Buffer.alloc(65).toString("base64")}` },
    ]) {
      await expect(subscribe(delivery), delivery.secret).rejects.toMatchObject({
        code: -32602,
      });
    }
    // Nothing listens on port 9, so a valid request fails at the challenge.
    await expect(subscribe({ url, secret })).rejects.toMatchObject({
      code: -32027,
      data: { reason: "connection_refused" },
    });
  });

  it("verifies the endpoint, delivers signed events and stops on unsubscribe", async () => {
    await serve();
    const receiver = await startEventsConformanceReceiver({ tls: certificate });
    closers.push(() => receiver.close());
    const manager = await connect("?eventsCaller=trusted");
    const slot = await receiver.allocateSlot({
      logicalSubscriptionId: "fixture-test",
      idempotencyKey: "fixture-test",
    });
    const delivery = { url: slot.callbackUrl, secret: slot.secret };

    const granted = await manager.subscribeServerEvents("fixture", {
      ...target,
      delivery,
      cursor: null,
      ttlMs: 30_000,
    });
    expect(granted.id).toMatch(/^sub_[0-9a-f]{16}$/);
    expect(Date.parse(String(granted.refreshBefore))).toBeGreaterThan(
      Date.now()
    );
    await receiver.reconcile(slot.slotId, granted.id);

    const events = () =>
      receiver.observations.filter((seen) => seen.bodyKind === "event");
    await vi.waitFor(
      () => expect(events().length).toBeGreaterThanOrEqual(2),
      patience
    );
    expect(receiver.observations[0]).toMatchObject({
      bodyKind: "verification",
      status: 200,
    });
    for (const seen of events()) {
      // The receiver answers 200 only when the signature verifies.
      expect(seen).toMatchObject({
        status: 200,
        subscriptionIdHeader: granted.id,
        contentType: "application/json",
        eventName: FIXTURE_EVENT_NAME,
      });
      expect(seen.webhookId).toMatch(/^msg_[A-Za-z0-9_-]+$/);
      expect(seen.webhookId).not.toContain(seen.eventId);
    }

    const refreshed = await manager.subscribeServerEvents("fixture", {
      ...target,
      delivery,
      cursor: null,
    });
    expect(refreshed).toMatchObject({
      id: granted.id,
      deliveryStatus: { active: true, lastError: null },
    });
    const noExpiry = await manager.subscribeServerEvents("fixture", {
      ...target,
      delivery,
      cursor: null,
      ttlMs: null,
    });
    expect(noExpiry.refreshBefore).toBeNull();

    const unsubscribe = { ...target, delivery: { url: delivery.url } };
    await expect(
      manager.unsubscribeServerEvents("fixture", unsubscribe)
    ).resolves.toBe("removed");
    await expect(
      manager.probeServerEvents("fixture", "events/unsubscribe", unsubscribe)
    ).rejects.toMatchObject({ code: -32023, data: { kind: "subscription" } });
    const settled = events().length;
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(events().length).toBeLessThanOrEqual(settled + 1);
  }, 20_000);

  it.each(["replay", "cached challenge"])(
    "delays forbidden delivery after a %s",
    async (scenario) => {
      const attempts: number[] = [];
      let challenges = 0;
      await serve({
        deliveryFetch: async (_, init) => {
          const body = JSON.parse(String(init?.body));
          if (body.type === "verification") challenges++;
          else attempts.push(Date.now());
          return Response.json({});
        },
      });
      const manager = await connect(
        "?eventsCaller=trusted&webhook=ignore-challenge&eventsForbiddenDelayMs=500"
      );
      const delivery = { url: "https://example.com/hook", secret };
      const emit = () => manager.executeTool("fixture", FIXTURE_EMIT_TOOL, {});
      if (scenario === "replay") {
        await emit();
      } else {
        await manager.subscribeServerEvents("fixture", {
          ...target,
          delivery,
          cursor: null,
        });
        await manager.subscribeServerEvents("fixture", {
          ...target,
          arguments: { workspace: "other" },
          delivery,
          cursor: null,
        });
      }
      const start = Date.now();
      if (scenario === "replay") {
        await manager.subscribeServerEvents("fixture", {
          ...target,
          delivery,
          cursor: "fx:0",
        });
      } else {
        await emit();
      }
      expect(challenges).toBe(1);
      await vi.waitFor(
        () => expect(attempts).toHaveLength(scenario === "replay" ? 1 : 2),
        patience
      );
      expect(Math.min(...attempts) - start).toBeGreaterThanOrEqual(495);
    }
  );

  it("repeats a successful delivery to the original and a later subscriber", async () => {
    await serve();
    const manager = await connect(
      "?eventsCaller=trusted&eventsDuplicateMs=700"
    );
    const first = await scriptedEndpoint([]);
    const second = await scriptedEndpoint([]);
    const subscribe = (url: string) =>
      manager.subscribeServerEvents("fixture", {
        ...target,
        delivery: { url, secret },
        cursor: null,
      });
    await subscribe(first.url);
    await manager.executeTool("fixture", FIXTURE_EMIT_TOOL, {});
    await vi.waitFor(() => expect(first.posts).toHaveLength(1), patience);
    await subscribe(second.url);
    await vi.waitFor(() => {
      expect(first.posts).toHaveLength(2);
      expect(second.posts).toHaveLength(1);
    }, patience);
    expect(first.posts[1]).toEqual(first.posts[0]);
    expect(first.posts[0]?.status).toBe(200);
    expect(second.posts[0]?.eventId).toEqual(first.posts[0]?.eventId);
    expect(second.posts[0]?.webhookId).not.toEqual(first.posts[0]?.webhookId);
  });

  it("retries a 503 with the same webhook-id, and never retries a 410", async () => {
    await serve();
    const manager = await connect("?eventsCaller=trusted");
    const endpoint = await scriptedEndpoint([503, 410]);
    await manager.subscribeServerEvents("fixture", {
      ...target,
      delivery: { url: endpoint.url, secret },
      cursor: null,
    });
    const answered = (status: number) =>
      endpoint.posts.find((post) => post.status === status);
    const postsOf = (eventId: string | undefined) =>
      endpoint.posts.filter((post) => post.eventId === eventId);
    // The event answered 503 comes again, under the same webhook-id.
    await vi.waitFor(
      () => expect(postsOf(answered(503)?.eventId)).toHaveLength(2),
      patience
    );
    const [first, second] = postsOf(answered(503)?.eventId);
    expect(second).toMatchObject({ webhookId: first?.webhookId, status: 200 });
    // The event answered 410 does not, however long the retries would run.
    await vi.waitFor(() => expect(answered(410)).toBeDefined(), patience);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(postsOf(answered(410)?.eventId)).toHaveLength(1);

    const status = await manager.subscribeServerEvents("fixture", {
      ...target,
      delivery: { url: endpoint.url, secret },
      cursor: null,
    });
    expect(status.deliveryStatus).toMatchObject({ active: true });
  }, 20_000);
});

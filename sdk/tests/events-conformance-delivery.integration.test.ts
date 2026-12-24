import { afterEach, describe, expect, it } from "vitest";
import http from "node:http";
import {
  previewEventsConformanceActions,
  runEventsConformance,
  startEventsConformanceReceiver,
  type EventsConformanceProgressEvent,
  type EventsConformanceReceiver,
} from "../src/events-conformance/index.js";
import { DRAFT_PROFILE_ID } from "../src/events/profiles.js";
import { MCPClientManager } from "../src/mcp-client-manager/MCPClientManager.js";
import { startEventsFixture, type EventsFixtureHandle } from "./support/events-fixture.js";
import { mintTestCertificate, trustingFetch } from "./support/events-tls.js";

describe("events conformance: shared triggers & 3-mode delivery", () => {
  const fixtures: EventsFixtureHandle[] = [];
  const receivers: EventsConformanceReceiver[] = [];
  const managers: MCPClientManager[] = [];
  const servers: http.Server[] = [];

  afterEach(async () => {
    for (const m of managers.splice(0)) await m.disconnectAllServers();
    for (const r of receivers.splice(0)) await r.close();
    for (const f of fixtures.splice(0)) await f.close();
    for (const s of servers.splice(0)) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  async function setup(options: Parameters<typeof startEventsFixture>[0] = {}) {
    const certificate = mintTestCertificate();
    const deliver = trustingFetch(certificate);
    const fixture = await startEventsFixture({
      deliveryFetch: async (input, init) => {
        if (input === "http://callback.invalid/hooks" && typeof init?.body === "string") {
          const { challenge } = JSON.parse(init.body);
          return Response.json({ challenge });
        }
        return deliver(input, init);
      },
      heartbeatMs: 50,
      ...options,
    });
    fixtures.push(fixture);
    const receiver = await startEventsConformanceReceiver({ tls: certificate });
    receivers.push(receiver);
    const manager = new MCPClientManager();
    managers.push(manager);
    await manager.connectToServer("srv", {
      url: fixture.url,
      timeout: 5_000,
    });
    return { fixture, receiver, manager };
  }

  it("shares one tool trigger across webhook, poll, and push and verifies all 3 independently", async () => {
    const { receiver, manager } = await setup();
    const progress: EventsConformanceProgressEvent[] = [];
    const sharedTrigger = {
      kind: "tool" as const,
      toolName: "publish_event",
      arguments: {
        name: "comment.created",
        data: { document_id: "doc-1", id: "shared-1" },
      },
    };

    const result = await runEventsConformance({
      manager,
      serverId: "srv",
      profile: DRAFT_PROFILE_ID,
      receiver,
      targets: {
        webhook: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: sharedTrigger,
        },
        poll: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: sharedTrigger,
        },
        push: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: sharedTrigger,
        },
      },
      waitForEventMs: 3_000,
      onProgress: (ev) => progress.push(ev),
    });

    expect(result.outcome).toBe("passed");
    expect(result.triggers).toHaveLength(1);
    expect(result.triggers?.[0]?.modes.sort()).toEqual(["poll", "push", "webhook"]);
    expect(result.triggers?.[0]?.status).toBe("completed");
    expect(result.deliveries?.webhook?.eventName).toBe("comment.created");
    expect(result.deliveries?.poll?.eventName).toBe("comment.created");
    expect(result.deliveries?.push?.eventName).toBe("comment.created");
    expect(result.checks.find((c) => c.id === "events-poll-delivery")?.status).toBe("passed");
    expect(result.checks.find((c) => c.id === "events-push-delivery")?.status).toBe("passed");
    expect(result.checks.find((c) => c.id === "events-delivery-signature")?.status).toBe("passed");
    expect(result.cleanupErrors).toBeUndefined();

    // Modes were ready before trigger started.
    const readyIdx = progress.findIndex((p) => p.phase === "modes_ready");
    const triggerIdx = progress.findIndex((p) => p.phase === "trigger_started");
    expect(readyIdx).toBeGreaterThanOrEqual(0);
    expect(triggerIdx).toBeGreaterThan(readyIdx);
  });

  it("grades each mode independently when one mode omits delivery", async () => {
    const { receiver, manager } = await setup({
      deliveryBehavior: { omit: { poll: true } },
    });
    const sharedTrigger = {
      kind: "tool" as const,
      toolName: "publish_event",
      arguments: {
        name: "comment.created",
        data: { document_id: "doc-1", id: "partial-1" },
      },
    };

    const result = await runEventsConformance({
      manager,
      serverId: "srv",
      profile: DRAFT_PROFILE_ID,
      receiver,
      targets: {
        webhook: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: sharedTrigger,
        },
        poll: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: sharedTrigger,
        },
        push: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: sharedTrigger,
        },
      },
      waitForEventMs: 400,
    });

    expect(result.outcome).toBe("incomplete");
    expect(result.checks.find((c) => c.id === "events-delivery-signature")?.status).toBe("passed");
    expect(result.checks.find((c) => c.id === "events-push-delivery")?.status).toBe("passed");
    const pollCheck = result.checks.find((c) => c.id === "events-poll-delivery");
    expect(pollCheck?.status).toBe("skipped");
    expect(pollCheck?.skipReason).toBe("could-not-run");
  });

  it("supports wait mode without sending any request and receives an external event", async () => {
    const { fixture, receiver, manager } = await setup();

    const result = await runEventsConformance({
      manager,
      serverId: "srv",
      profile: DRAFT_PROFILE_ID,
      receiver,
      targets: {
        webhook: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: { kind: "wait" },
        },
        poll: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: { kind: "wait" },
        },
        push: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: { kind: "wait" },
        },
      },
      waitForEventMs: 3_000,
      onProgress: (ev) => {
        if (ev.phase === "modes_ready") {
          void fixture.emit(
            "comment.created",
            { document_id: "doc-1" },
            { id: "external-wait" }
          );
        }
      },
    });

    expect(result.outcome).toBe("passed");
    expect(result.triggers).toHaveLength(1);
    expect(result.triggers?.[0]?.triggerKind).toBe("wait");
    expect(result.triggers?.[0]?.status).toBe("skipped_wait");
    expect(result.deliveries?.webhook?.eventName).toBe("comment.created");
    expect(result.deliveries?.poll?.eventName).toBe("comment.created");
    expect(result.deliveries?.push?.eventName).toBe("comment.created");
  });

  it("sends one HTTP POST in URL trigger mode with custom headers and keeps secrets out of results", async () => {
    const { fixture, receiver, manager } = await setup();
    let postCount = 0;
    let seenAuth: string | undefined;
    let seenBody: Record<string, unknown> | undefined;

    const triggerServer = http.createServer((req, res) => {
      postCount += 1;
      seenAuth = req.headers.authorization;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        seenBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        void fixture.emit("comment.created", { document_id: "doc-1" }, { via: "url" });
        res.statusCode = 200;
        res.end("ok");
      });
    });
    servers.push(triggerServer);
    await new Promise<void>((resolve) => triggerServer.listen(0, "127.0.0.1", resolve));
    const addr = triggerServer.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const urlTrigger = {
      kind: "url" as const,
      url: `http://127.0.0.1:${port}/trigger?token=super-secret-query`,
      headers: { Authorization: "Bearer super-secret-header" },
      body: { document_id: "doc-1" },
    };

    const result = await runEventsConformance({
      manager,
      serverId: "srv",
      profile: DRAFT_PROFILE_ID,
      receiver,
      targets: {
        webhook: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: urlTrigger,
        },
        poll: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: urlTrigger,
        },
      },
      waitForEventMs: 3_000,
    });

    expect(postCount).toBe(1);
    expect(seenAuth).toBe("Bearer super-secret-header");
    expect(seenBody).toEqual({ document_id: "doc-1" });
    expect(result.checks.find((c) => c.id === "events-poll-delivery")?.status).toBe("passed");
    expect(result.checks.find((c) => c.id === "events-delivery-signature")?.status).toBe("passed");

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain("super-secret-header");
    expect(serialized).not.toContain("super-secret-query");
  });

  it("preserves uncertainty without retrying when a trigger response is lost, and still accepts arrived delivery", async () => {
    const { fixture, receiver, manager } = await setup();
    let fetchCalls = 0;

    const result = await runEventsConformance({
      manager,
      serverId: "srv",
      profile: DRAFT_PROFILE_ID,
      receiver,
      targets: {
        poll: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: { kind: "url", url: "https://example.test/trigger" },
        },
      },
      checkIds: ["events-capability-declared", "events-list-shape", "events-poll-null-cursor", "events-poll-delivery"],
      waitForEventMs: 2_000,
      triggerFetch: async () => {
        fetchCalls += 1;
        // Event is emitted on the server, then connection drops before response arrives.
        await fixture.emit("comment.created", { document_id: "doc-1" }, { id: "lost-resp" });
        throw new Error("socket hang up");
      },
    });

    expect(fetchCalls).toBe(1);
    expect(result.triggers?.[0]?.status).toBe("uncertain");
    expect(result.checks.find((c) => c.id === "events-poll-delivery")?.status).toBe("passed");
  });

  it("does not treat push heartbeats as event delivery", async () => {
    const { manager } = await setup({ heartbeatMs: 60 });

    const result = await runEventsConformance({
      manager,
      serverId: "srv",
      profile: DRAFT_PROFILE_ID,
      targets: {
        push: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: { kind: "wait" },
        },
      },
      checkIds: ["events-capability-declared", "events-list-shape", "events-push-delivery"],
      waitForEventMs: 250,
    });

    const pushCheck = result.checks.find((c) => c.id === "events-push-delivery");
    expect(pushCheck?.status).toBe("skipped");
    expect(pushCheck?.skipReason).toBe("could-not-run");
    expect(pushCheck?.message).toMatch(/heartbeat/i);
    expect(result.outcome).toBe("incomplete");
  });

  it("supports cancellation via AbortSignal and cleans up without hanging", async () => {
    const { receiver, manager } = await setup();
    const controller = new AbortController();

    const result = await runEventsConformance({
      manager,
      serverId: "srv",
      profile: DRAFT_PROFILE_ID,
      receiver,
      targets: {
        webhook: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: { kind: "wait" },
        },
        push: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: { kind: "wait" },
        },
      },
      waitForEventMs: 10_000,
      signal: controller.signal,
      onProgress: (ev) => {
        if (ev.phase === "modes_ready") {
          setTimeout(() => controller.abort(), 50);
        }
      },
    });

    expect(result.cancelled).toBe(true);
    expect(result.outcome).toBe("incomplete");
    expect(result.durationMs).toBeLessThan(3_000);
    expect(result.cleanupErrors).toBeUndefined();
  });

  it("collapses identical triggers and counts outgoing calls accurately in previewEventsConformanceActions", () => {
    const shared = {
      kind: "tool" as const,
      toolName: "publish_event",
      arguments: { repo: "a", flag: true },
    };
    const reordered = {
      kind: "tool" as const,
      toolName: "publish_event",
      arguments: { flag: true, repo: "a" },
    };
    const preview = previewEventsConformanceActions({
      webhook: { eventName: "comment.created", arguments: { repo: "a" }, trigger: shared },
      poll: { eventName: "comment.created", arguments: { repo: "a" }, trigger: reordered },
      push: { eventName: "comment.created", arguments: { repo: "a" }, trigger: { kind: "wait" } },
    });

    expect(preview.actions).toHaveLength(2);
    expect(preview.outgoingCallCount).toBe(1);
    expect(preview.actions[0]?.modes.sort()).toEqual(["poll", "webhook"]);
    expect(preview.actions[0]?.sendsRequest).toBe(true);
    expect(preview.actions[1]?.modes).toEqual(["push"]);
    expect(preview.actions[1]?.sendsRequest).toBe(false);
  });

  it("resolves auto-selected events before grouping in previewEventsConformanceActions and never merges unresolved modes", () => {
    const sharedTrigger = {
      kind: "tool" as const,
      toolName: "publish_event",
      arguments: { ok: true },
    };

    expect(() => previewEventsConformanceActions({
      poll: { eventName: "a", trigger: { ...sharedTrigger, delayMs: 2 ** 31 } },
    }, false)).toThrow(/delayMs/);
    expect(previewEventsConformanceActions({
      poll: { eventName: "", trigger: sharedTrigger },
      push: { eventName: "__auto__:poll", trigger: sharedTrigger },
    }, false).outgoingCallCount).toBe(2);

    // Catalog where webhook auto-selects event A and poll auto-selects event B:
    // preview MUST show 2 actions, never 1.
    const distinctCatalog = [
      { name: "webhook.only", delivery: ["webhook"] },
      { name: "poll.only", delivery: ["poll"] },
    ];
    const distinctPreview = previewEventsConformanceActions(
      {
        webhook: { eventName: "", trigger: sharedTrigger },
        poll: { eventName: "", trigger: sharedTrigger },
      },
      false,
      distinctCatalog
    );
    expect(distinctPreview.outgoingCallCount).toBe(2);
    expect(distinctPreview.actions).toHaveLength(2);
    expect(distinctPreview.actions.map((a) => a.eventName).sort()).toEqual([
      "poll.only",
      "webhook.only",
    ]);

    // Catalog where both auto-select the SAME event: groups into 1 shared action.
    const sharedCatalog = [
      { name: "comment.created", delivery: ["webhook", "poll"] },
    ];
    const sharedPreview = previewEventsConformanceActions(
      {
        webhook: { eventName: "", trigger: sharedTrigger },
        poll: { eventName: "", trigger: sharedTrigger },
      },
      false,
      sharedCatalog
    );
    expect(sharedPreview.outgoingCallCount).toBe(1);
    expect(sharedPreview.actions).toHaveLength(1);
    expect(sharedPreview.actions[0]?.eventName).toBe("comment.created");

    // Without catalog, unresolved auto-selected modes NEVER collapse into 1 action.
    const unresolvedPreview = previewEventsConformanceActions({
      webhook: { eventName: "", trigger: sharedTrigger },
      poll: { eventName: "", trigger: sharedTrigger },
    });
    expect(unresolvedPreview.outgoingCallCount).toBe(2);
    expect(unresolvedPreview.actions).toHaveLength(2);

    // Differing pre-trigger delayMs splits into separate trigger groups.
    const delayedPreview = previewEventsConformanceActions({
      webhook: {
        eventName: "comment.created",
        trigger: { ...sharedTrigger, delayMs: 250 },
      },
      poll: {
        eventName: "comment.created",
        trigger: { ...sharedTrigger, delayMs: 1000 },
      },
    });
    expect(delayedPreview.outgoingCallCount).toBe(2);
    expect(delayedPreview.actions[0]?.label).toContain("after 250ms");
    expect(delayedPreview.actions[1]?.label).toContain("after 1000ms");
  });

  it("delays tool trigger execution by delayMs and supports per-mode waitForEventMs", async () => {
    const { manager } = await setup();
    const start = Date.now();
    const result = await runEventsConformance({
      manager,
      serverId: "srv",
      profile: DRAFT_PROFILE_ID,
      checkIds: ["events-poll-delivery"],
      waitForEventMs: 500,
      targets: {
        poll: {
          eventName: "comment.created",
          arguments: { document_id: "doc-1" },
          trigger: {
            kind: "tool",
            toolName: "publish_event",
            arguments: {
              name: "comment.created",
              data: { document_id: "doc-1", id: "delayed-1" },
            },
            delayMs: 120,
          },
          waitForEventMs: 4_000,
        },
      },
    });

    expect(Date.now() - start).toBeGreaterThanOrEqual(100);
    expect(result.deliveries?.poll?.eventName).toBe("comment.created");
    expect(
      result.checks.find((c) => c.id === "events-poll-delivery")?.status
    ).toBe("passed");
  });
});

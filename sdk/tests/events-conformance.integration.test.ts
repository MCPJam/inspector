/**
 * Events conformance against the official-SDK fixture: the conformant server
 * passes both profiles (MUST vs SHOULD kept apart), and each switchable fault
 * turns exactly the check that owns it red. A plain-http receiver is labelled
 * without overriding the individual check results.
 */

import { afterEach, describe, expect, it } from "vitest";
import { createEventsConformanceReport } from "../src/conformance-report-events.js";
import { MCPClientManager } from "../src/mcp-client-manager/index.js";
import {
  runEventsConformance,
  startEventsConformanceReceiver,
  type EventsCheckId,
  type EventsConformanceReceiver,
  type EventsConformanceResult,
} from "../src/events-conformance/index.js";
import {
  BETA_PROFILE_ID,
  CHATGPT_2026_09_30_PROFILE_ID,
  CHATGPT_PROFILE_ID,
  DRAFT_PROFILE_ID,
} from "../src/events/profiles.js";
import {
  startEventsFixture,
  type EventsFixtureHandle,
} from "./support/events-fixture.js";
import { mintTestCertificate, trustingFetch } from "./support/events-tls.js";

const SERVER_ID = "events-conformance";
const opened: {
  fixtures: EventsFixtureHandle[];
  receivers: EventsConformanceReceiver[];
  managers: MCPClientManager[];
} = { fixtures: [], receivers: [], managers: [] };

afterEach(async () => {
  await Promise.all(
    opened.managers.map((m) => m.disconnectAllServers().catch(() => {}))
  );
  await Promise.all(opened.fixtures.map((f) => f.close()));
  await Promise.all(opened.receivers.map((r) => r.close()));
  opened.fixtures = [];
  opened.receivers = [];
  opened.managers = [];
});

async function run(options: {
  fixture?: Parameters<typeof startEventsFixture>[0];
  profile?:
    | typeof BETA_PROFILE_ID
    | typeof DRAFT_PROFILE_ID
    | typeof CHATGPT_PROFILE_ID
    | typeof CHATGPT_2026_09_30_PROFILE_ID;
  insecureReceiver?: boolean;
  omitReceiver?: boolean;
  corruptEventSignature?: boolean;
  noDelivery?: boolean;
  checkIds?: EventsCheckId[];
  protocolVersion?: "2025-11-25" | "2026-07-28";
  baseFetch?: typeof fetch;
}): Promise<{ result: EventsConformanceResult; fixture: EventsFixtureHandle }> {
  const certificate = mintTestCertificate();
  const deliver = trustingFetch(certificate);
  const fixture = await startEventsFixture({
    deliveryFetch: async (input, init) => {
      if (
        String(input).startsWith("http://callback.invalid/hooks/") &&
        typeof init?.body === "string"
      ) {
        const { challenge } = JSON.parse(init.body);
        return Response.json({ challenge });
      }
      if (
        options.corruptEventSignature &&
        typeof init?.body === "string" &&
        JSON.parse(init.body).type !== "verification"
      ) {
        const headers = new Headers(init.headers);
        headers.set(
          "webhook-signature",
          "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
        );
        return deliver(input, { ...init, headers });
      }
      return deliver(input, init);
    },
    heartbeatMs: 50,
    ...options.fixture,
  });
  opened.fixtures.push(fixture);
  const receiver = await startEventsConformanceReceiver(
    options.insecureReceiver ? {} : { tls: certificate }
  );
  opened.receivers.push(receiver);
  const manager = new MCPClientManager();
  opened.managers.push(manager);
  await manager.connectToServer(SERVER_ID, {
    url: fixture.url,
    timeout: 10_000,
    baseFetch: options.baseFetch,
    ...(options.protocolVersion
      ? { mcpProtocolVersion: options.protocolVersion as never }
      : {}),
  });
  const result = await runEventsConformance({
    manager,
    serverId: SERVER_ID,
    profile: options.profile ?? DRAFT_PROFILE_ID,
    receiver: options.omitReceiver ? undefined : receiver,
    checkIds: options.checkIds,
    eventArguments: { "comment.created": { document_id: "doc_c" } },
    runTimeoutSeconds: options.noDelivery ? 1 : 15,
    triggerEvent: async (name, args) => {
      if (options.noDelivery) return;
      await fixture.emit(name, {
        ...args,
        comment_id: "c1",
        text: "conformance",
      });
    },
  });
  return { result, fixture };
}

const status = (result: EventsConformanceResult, id: string) =>
  result.checks.find((check) => check.id === id)?.status;

describe("events conformance", () => {
  it("passes Events Beta using the Beta message ID and error checks", async () => {
    const { result, fixture } = await run({
      fixture: { beta: true },
      profile: BETA_PROFILE_ID,
    });
    expect(result.outcome).toBe("passed");
    expect(result.profile).toBe(BETA_PROFILE_ID);
    expect(status(result, "events-capability-declared")).toBe("passed");
    expect(status(result, "events-webhook-message-id")).toBe("passed");
    expect(status(result, "events-webhook-id-equals-event-id")).toBeUndefined();
    expect(status(result, "events-consent-failure-blocks-delivery")).toBe(
      "passed"
    );
    expect(status(result, "events-unsubscribe-twice")).toBe("passed");
    expect(fixture.subscriptions()).toHaveLength(0);
  });

  it("reports a missing Beta result discriminator as a list violation", async () => {
    const { result } = await run({
      fixture: { beta: true },
      profile: BETA_PROFILE_ID,
      baseFetch: (input, init) => {
        const request =
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
        return request?.method === "events/list"
          ? Promise.resolve(
              Response.json({
                jsonrpc: "2.0",
                id: request.id,
                result: { events: [] },
              })
            )
          : fetch(input, init);
      },
    });
    expect(result.outcome).toBe("failed");
    expect(
      result.checks.find((check) => check.id === "events-list-shape")
    ).toMatchObject({
      status: "failed",
      message: expect.stringContaining("resultType"),
    });
  });

  it("passes the conformant fixture on the draft profile", async () => {
    const { result } = await run({});
    const notPassed = result.checks.filter((c) => c.status !== "passed");
    expect(notPassed).toEqual([
      expect.objectContaining({
        id: "chatgpt-readiness-webhook-listed",
        status: "skipped",
      }),
      expect.objectContaining({
        id: "chatgpt-readiness-protocol-version",
        status: "skipped",
      }),
      expect.objectContaining({
        id: "chatgpt-readiness-transport",
        status: "skipped",
      }),
    ]);
    expect(result.outcome).toBe("passed");
    expect(result.profile).toBe("draft@28ec35e");
  });

  it("passes the ChatGPT readiness profile on 2026-07-28", async () => {
    const { result } = await run({
      profile: CHATGPT_PROFILE_ID,
      protocolVersion: "2026-07-28",
    });
    expect(status(result, "chatgpt-readiness-webhook-listed")).toBe("passed");
    expect(status(result, "chatgpt-readiness-protocol-version")).toBe("passed");
    expect(status(result, "chatgpt-readiness-transport")).toBe("passed");
    expect(
      result.checks.find((c) => c.id === "events-delivery-body-size")?.strength
    ).toBe("MUST");
    expect(result.outcome).toBe("passed");
  });

  it("passes current ChatGPT readiness over Streamable HTTP with initialize", async () => {
    const { result } = await run({
      profile: CHATGPT_PROFILE_ID,
      protocolVersion: "2025-11-25",
    });
    expect(status(result, "chatgpt-readiness-protocol-version")).toBe("passed");
    expect(status(result, "chatgpt-readiness-transport")).toBe("passed");
    expect(
      result.checks.find((c) => c.id === "chatgpt-readiness-protocol-version")
        ?.title
    ).toBe("The connection negotiated 2025-11-25");
  });

  it("keeps the 2026-09-30 snapshot's rule: only 2026-07-28 passed", async () => {
    const { result } = await run({
      profile: CHATGPT_2026_09_30_PROFILE_ID,
      protocolVersion: "2025-11-25",
    });
    expect(status(result, "chatgpt-readiness-protocol-version")).toBe("failed");
  });

  it("fails the https MUST when the server accepts plain-http callbacks", async () => {
    const { result } = await run({ fixture: { allowInsecureCallbacks: true } });
    expect(status(result, "events-subscribe-rejects-http-callback")).toBe(
      "failed"
    );
    expect(result.outcome).toBe("failed");
  });

  it("fails the subscription-id header check when the server returns a wrong id", async () => {
    const { result } = await run({
      fixture: { misbehavior: { wrongId: true } },
    });
    expect(status(result, "events-subscription-id-header")).toBe("failed");
  });

  it("detects forged signatures (the challenge itself fails verification)", async () => {
    const { result } = await run({
      fixture: { misbehavior: { badSignature: true } },
    });
    expect(status(result, "events-subscribe-result-shape")).toBe("failed");
    expect(result.outcome).toBe("failed");
  });

  it("treats a server that skips the challenge as consent by another method, not a failure", async () => {
    const { result } = await run({
      fixture: { misbehavior: { skipConsent: true } },
    });
    expect(
      result.checks.find((c) => c.id === "events-receiver-consent")
    ).toMatchObject({
      status: "skipped",
      skipReason: "not-applicable",
    });
  });

  it("accepts NotFound on a second unsubscribe", async () => {
    const { result } = await run({});
    expect(
      result.checks.find((c) => c.id === "events-unsubscribe-twice")?.message
    ).toMatch(/second already-gone/);
  });

  it("warns (SHOULD) rather than fails when the grant exceeds the request", async () => {
    const { result } = await run({
      fixture: { minTtlMs: 3 * 60 * 60 * 1000, maxTtlMs: 4 * 60 * 60 * 1000 },
    });
    expect(
      result.checks.find((c) => c.id === "events-granted-lifetime")
    ).toMatchObject({
      strength: "SHOULD",
      status: "warned",
    });
    expect(result.outcome).toBe("passed");
  });

  it("checks push heartbeats when selected", async () => {
    const certificate = mintTestCertificate();
    const fixture = await startEventsFixture({
      deliveryFetch: trustingFetch(certificate),
      heartbeatMs: 50,
    });
    opened.fixtures.push(fixture);
    const manager = new MCPClientManager();
    opened.managers.push(manager);
    await manager.connectToServer(SERVER_ID, {
      url: fixture.url,
      timeout: 10_000,
    });
    const heartbeat = await runEventsConformance({
      manager,
      serverId: SERVER_ID,
      profile: DRAFT_PROFILE_ID,
      eventArguments: { "comment.created": { document_id: "doc_c" } },
      checkIds: ["events-push-heartbeat"],
      pushHeartbeatWaitMs: 2_000,
    });
    expect(heartbeat.checks).toEqual([
      expect.objectContaining({
        id: "events-push-heartbeat",
        status: "passed",
        strength: "MUST",
      }),
    ]);
  });

  const httpsCheck = "events-subscribe-rejects-http-callback";
  const signature = "events-delivery-signature";

  it("scores HTTP acceptance and signed delivery separately", async () => {
    const { result, fixture } = await run({
      insecureReceiver: true,
      fixture: { allowInsecureCallbacks: true },
      checkIds: [httpsCheck, signature],
    });
    expect(result.overrides).toEqual(["insecure-local-receiver"]);
    expect(status(result, httpsCheck)).toBe("failed");
    expect(result.httpCallbackAccepted).toBe(true);
    expect(status(result, signature)).toBe("passed");
    expect(createEventsConformanceReport(result).score).toMatchObject({
      score: 50,
      outcome: "failed",
    });
    expect(fixture.subscriptions()).toHaveLength(0);
  });

  it("can pass a signed HTTP delivery when HTTPS is unselected", async () => {
    const { result } = await run({
      insecureReceiver: true,
      fixture: { allowInsecureCallbacks: true },
      checkIds: [signature],
    });
    expect(result.passed).toBe(true);
    expect(status(result, httpsCheck)).toBeUndefined();
  });

  it("runs the HTTPS requirement independently of receiver setup", async () => {
    const { result } = await run({
      omitReceiver: true,
      checkIds: [httpsCheck],
    });
    expect(status(result, httpsCheck)).toBe("passed");
  });

  // With `echoSecretInError`, the text of the refusal does not mention HTTPS.
  it.each([false, true])(
    "excludes blocked HTTP probes without crediting untested behavior or triggering, echoSecretInError=%s",
    async (echoSecretInError) => {
      const { result } = await run({
        insecureReceiver: true,
        fixture: { misbehavior: { echoSecretInError } },
        checkIds: [
          httpsCheck,
          signature,
          "events-subscribe-rejects-invalid-secret",
          "events-subscribe-result-shape",
          "events-consent-failure-blocks-delivery",
          "events-no-redirect-follow",
        ],
      });
      expect(status(result, httpsCheck)).toBe("passed");
      for (const check of result.checks.filter((c) => c.id !== httpsCheck)) {
        expect(check).toMatchObject({
          status: "skipped",
          skipReason: "could-not-run",
          details: { missingInput: "eventsWebhookReceiver" },
        });
      }
      expect(result.triggers ?? []).toHaveLength(0);
      expect(createEventsConformanceReport(result).score).toMatchObject({
        applicable: 1,
        score: 100,
        outcome: "passed",
        couldNotRun: 5,
      });
    }
  );

  it("fails a bad signature after a successful HTTPS challenge", async () => {
    const { result } = await run({
      corruptEventSignature: true,
      checkIds: [httpsCheck, signature],
    });
    expect(status(result, httpsCheck)).toBe("passed");
    expect(status(result, signature)).toBe("failed");
    expect(createEventsConformanceReport(result).score).toMatchObject({
      score: 50,
      outcome: "failed",
    });
  });

  it("keeps a delivery timeout in the denominator and removes its subscription", async () => {
    const { result, fixture } = await run({
      noDelivery: true,
      checkIds: [httpsCheck, signature],
    });
    expect(result.outcome).toBe("incomplete");
    expect(createEventsConformanceReport(result).score).toMatchObject({
      score: 50,
      applicable: 2,
    });
    expect(fixture.subscriptions()).toHaveLength(0);
  });

  it("records GET redirects only for a live trap", async () => {
    const receiver = await startEventsConformanceReceiver();
    opened.receivers.push(receiver);
    const slot = await receiver.allocateSlot({
      logicalSubscriptionId: "test",
      idempotencyKey: "test",
    });
    const trap = slot.callbackUrl.replace("/s/", "/s/trap");
    expect((await fetch(trap)).status).toBe(404);
    await receiver.redirect(slot.slotId);
    expect((await fetch(slot.callbackUrl)).status).toBe(404);
    expect((await fetch(trap)).status).toBe(200);
    expect(receiver.getRedirectHits(slot.slotId)).toEqual([
      new URL(trap).pathname,
    ]);
    expect(receiver.observations).toHaveLength(0);
  });

  it.each([true, false])(
    "preserves HTTP acceptance when reconciliation succeeds=%s",
    async (reconciled) => {
      const fixture = await startEventsFixture({
        allowInsecureCallbacks: true,
      });
      opened.fixtures.push(fixture);
      const receiver = await startEventsConformanceReceiver();
      opened.receivers.push(receiver);
      const manager = new MCPClientManager();
      opened.managers.push(manager);
      await manager.connectToServer(SERVER_ID, { url: fixture.url });
      if (!reconciled)
        receiver.reconcile = async () => {
          throw new Error("offline");
        };
      const id = "events-subscribe-result-shape";
      const checkpoints: EventsConformanceResult[] = [];
      const result = await runEventsConformance({
        manager,
        serverId: SERVER_ID,
        profile: DRAFT_PROFILE_ID,
        receiver,
        checkIds: [httpsCheck, id],
        onCheckComplete: async (partial) => {
          checkpoints.push(partial);
        },
        checkInputs: {
          [httpsCheck]: {
            eventName: "comment.created",
            arguments: { document_id: "doc_c" },
          },
          [id]: {
            eventName: "comment.created",
            arguments: { document_id: "doc_c" },
          },
        },
      });
      expect(status(result, id)).toBe("passed");
      expect(result.httpCallbackAccepted).toBe(true);
      expect(checkpoints).toHaveLength(2);
      expect(status(checkpoints[1]!, httpsCheck)).toBe("failed");
      expect(checkpoints[1]?.checks).toEqual(result.checks);
    }
  );

  it("unsubscribes if allocating the invalid-secret probe fails", async () => {
    const fixture = await startEventsFixture({ allowInsecureCallbacks: true });
    opened.fixtures.push(fixture);
    const receiver = await startEventsConformanceReceiver();
    opened.receivers.push(receiver);
    const manager = new MCPClientManager();
    opened.managers.push(manager);
    await manager.connectToServer(SERVER_ID, { url: fixture.url });
    const allocate = receiver.allocateSlot.bind(receiver);
    let calls = 0;
    receiver.allocateSlot = async (request) => {
      if (++calls === 2) throw new Error("No second slot");
      return allocate(request);
    };
    await expect(
      runEventsConformance({
        manager,
        serverId: SERVER_ID,
        profile: DRAFT_PROFILE_ID,
        receiver,
        checkIds: [
          "events-subscribe-result-shape",
          "events-subscribe-rejects-invalid-secret",
        ],
        eventArguments: { "comment.created": { document_id: "doc_c" } },
      })
    ).rejects.toThrow("No second slot");
    expect(fixture.subscriptions()).toHaveLength(0);
  });

  it("does not credit a redirect probe when the callback was never contacted", async () => {
    const { result } = await run({
      fixture: {
        deliveryFetch: async () => {
          throw new Error("offline");
        },
      },
      checkIds: ["events-no-redirect-follow"],
    });
    expect(result.checks[0]).toMatchObject({
      status: "skipped",
      skipReason: "could-not-run",
    });
    expect(result.checks[0]?.details).toBeUndefined();
  });

  it("fails a refused HTTPS callback and redacts echoed secrets", async () => {
    const { result } = await run({
      fixture: { misbehavior: { echoSecretInError: true } },
      checkIds: ["events-subscribe-result-shape", signature],
    });
    expect(result.outcome).toBe("failed");
    expect(createEventsConformanceReport(result).score.applicable).toBe(2);
    expect(JSON.stringify(result)).not.toMatch(/whsec_[A-Za-z0-9+/=]{10}/);
  });

  it("fails an HTTP callback that is refused with another code than -32602", async () => {
    const { result } = await run({
      insecureReceiver: true,
      fixture: {
        allowInsecureCallbacks: true,
        deliveryFetch: async () => {
          throw new Error("offline");
        },
      },
      checkIds: ["events-subscribe-result-shape", signature],
    });
    expect(status(result, "events-subscribe-result-shape")).toBe("failed");
    expect(createEventsConformanceReport(result).score.applicable).toBe(2);
  });

  it("fires the shared trigger only for polling when HTTP is blocked", async () => {
    const { result } = await run({
      insecureReceiver: true,
      checkIds: ["events-poll-delivery", signature],
    });
    expect(result.triggers).toHaveLength(1);
    expect(result.triggers?.[0]?.modes).toEqual(["poll"]);
    expect(status(result, "events-poll-delivery")).toBe("passed");
    expect(createEventsConformanceReport(result).score).toMatchObject({
      applicable: 1,
      score: 100,
    });
  });

  it("keeps a run with only blocked checks incomplete and unscored", async () => {
    const { result } = await run({
      insecureReceiver: true,
      checkIds: [signature],
    });
    expect(createEventsConformanceReport(result)).toMatchObject({
      score: { applicable: 0, score: null },
      outcome: "incomplete",
    });
  });
});

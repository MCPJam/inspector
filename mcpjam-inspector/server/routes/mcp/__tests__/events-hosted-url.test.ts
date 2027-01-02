/**
 * An MCPJam URL in the LOCAL app, end to end over real sockets: an events MCP
 * server, the local routes, the hosted relay, and a stand-in for the inbox.
 */

import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import { serve, type ServerType } from "@hono/node-server";
import { Hono } from "hono";
import { decodeJwt } from "jose";
import { MCPClientManager } from "@mcpjam/sdk";
import type { EventsSubscriptionView } from "@/shared/events-api";
import {
  startEventsFixture,
  type EventsFixtureHandle,
} from "../../../../../sdk/tests/support/events-fixture.js";
import * as conformanceReceiver from "../../../services/events/conformance-receiver.js";
import { openLocalConformanceReceiver } from "../../../services/events/local-conformance-receiver.js";
import {
  STUB_ADMIN_TOKEN,
  startInboxAdminStub,
  type InboxAdminStub,
} from "../../../services/events/__tests__/support/inbox-admin-stub.js";
import { rememberLocalBearerMiddleware } from "../../../utils/latest-local-bearer.js";
import { mapWebBoundaryError } from "../../web/boundary-error.js";
import { webErrorFromRoute } from "../../web/errors.js";
import { setWebEventsDepsForTests } from "../../web/events.js";
import eventsRelay from "../../web/events-relay.js";
import conformanceEvents from "../conformance-events.js";
import { createLocalEventsRouter } from "../events.js";

// The feed waits seconds between tries.
vi.mock("node:timers/promises", async (original) => {
  const actual = await original<typeof import("node:timers/promises")>();
  return {
    ...actual,
    setTimeout: (ms: number, value: unknown, options: object) =>
      actual.setTimeout(Math.min(ms, 20), value, options),
  };
});
vi.mock("../../../utils/conformance-events-rollout.js", () => ({
  resolveConformanceEventsRollout: async () => true,
}));

const SERVER_ID = "events-fixture";
const EVENT = "comment.created";

let fixture: EventsFixtureHandle;
let inbox: InboxAdminStub;
let manager: MCPClientManager;
let base: string;
const servers: ServerType[] = [];

function login(sub: string, secondsLeft = 300): string {
  const part = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const exp = Math.floor(Date.now() / 1000) + secondsLeft;
  return `${part({ alg: "none" })}.${part({ iss: "test", sub, exp })}.sig`;
}

async function listen(app: Hono): Promise<string> {
  const server = await new Promise<ServerType>((resolve) => {
    const started = serve(
      { fetch: app.fetch, port: 0, hostname: "127.0.0.1" },
      () => resolve(started),
    );
  });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  fixture = await startEventsFixture({ allowInsecureCallbacks: true });
  inbox = await startInboxAdminStub();
  vi.stubEnv("EVENTS_INBOX_URL", inbox.url);
  vi.stubEnv("EVENTS_INBOX_ADMIN_TOKEN", STUB_ADMIN_TOKEN);
  vi.stubEnv("EVENTS_INBOX_VIEWER_KEY", "v".repeat(40));
  setWebEventsDepsForTests({
    eventsAccess: async (_c, projectId) =>
      projectId === "p1" ? { scope: "own" } : null,
  });

  const hosted = new Hono();
  hosted.use("*", async (c, next) => {
    const { sub, exp } = decodeJwt(
      c.req.header("authorization")!.replace("Bearer ", ""),
    );
    if (exp! * 1000 <= Date.now()) return c.json({ code: "UNAUTHORIZED" }, 401);
    c.set("workosUserId" as never, sub as never);
    await next();
  });
  hosted.route("/api/web/events-relay", eventsRelay);
  hosted.onError((error, c) => webErrorFromRoute(c, mapWebBoundaryError(error)));
  vi.stubEnv("MCPJAM_HOSTED_API_URL", await listen(hosted));

  manager = new MCPClientManager();
  await manager.connectToServer(SERVER_ID, { url: fixture.url });
  const local = new Hono();
  local.use("*", async (c, next) => {
    c.mcpClientManager = manager;
    await next();
  });
  local.use("*", rememberLocalBearerMiddleware);
  local.route("/api/mcp/conformance/events", conformanceEvents);
  local.route(
    "/api/mcp/events",
    createLocalEventsRouter({ publicOrigin: () => `${base}/api/mcp/events/hooks` }),
  );
  base = await listen(local);
});

afterAll(async () => {
  await manager.disconnectAllServers().catch(() => {});
  await fixture.close();
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          if ("closeAllConnections" in server) server.closeAllConnections();
        }),
    ),
  );
  await inbox.close();
  setWebEventsDepsForTests(undefined);
  vi.unstubAllEnvs();
});

async function call(path: string, body?: unknown, bearer?: string) {
  const response = await fetch(`${base}/api/mcp/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

const request = (document_id: string, projectId = "p1") => ({
  projectId,
  serverId: SERVER_ID,
  eventName: EVENT,
  arguments: { document_id },
  mode: "webhook",
  host: null,
  receiver: { kind: "hosted" },
});

async function current(id: string, projectId = "p1"): Promise<EventsSubscriptionView> {
  const { body } = await call(`events/subscriptions?projectId=${projectId}`);
  return body.subscriptions.find((row: EventsSubscriptionView) => row.id === id);
}

const waitFor = <T>(check: () => Promise<T>) =>
  vi.waitFor(check, { timeout: 8_000, interval: 50 });

it("subscribes with an MCPJam URL and brings its deliveries into the local feed", async () => {
  const created = await call("events/subscriptions", request("doc"), login("ana"));
  expect(created.status).toBe(200);
  const { id } = created.body.subscription;
  const active = await waitFor(async () => {
    const row = await current(id);
    expect(row).toMatchObject({
      observedState: "active",
      receiverKind: "hosted",
      callbackVerifiedAt: expect.any(Number),
    });
    return row;
  });
  // The server got the inbox's address, not this machine's.
  expect(active.callbackUrl).toMatch(new RegExp(`^${inbox.url}/i/`));
  // Nothing here is plain HTTP on the person's machine, so nothing to accept.
  expect(active.overrides ?? []).toEqual([]);
  expect(JSON.stringify(active)).not.toMatch(/whsec_/);

  await fixture.emit(EVENT, { document_id: "doc", comment_id: "c1", text: "hey" });
  await waitFor(async () => {
    const { body } = await call("events/feed?after=0&limit=1000&projectId=p1");
    expect(
      body.entries.filter((entry: any) => entry.logicalSubscriptionId === id),
    ).toEqual([
      expect.objectContaining({
        kind: "event",
        origin: "webhook",
        data: { document_id: "doc", comment_id: "c1", text: "hey" },
      }),
    ]);
  });

  const inboxState = await call(`events/subscriptions/${id}/slot-state`);
  expect(inboxState).toMatchObject({ status: 200, body: { state: "active" } });

  const moved = await call(
    "events/subscriptions",
    { ...request("doc"), receiver: { kind: "local" }, overrides: ["insecure-local-receiver"] },
    login("ana"),
  );
  expect(moved.status).toBe(409);
  // Another person's login gets another inbox, so this is another receiver.
  expect((await call("events/subscriptions", request("doc"), login("bo"))).status).toBe(409);
  const again = await call("events/subscriptions", request("doc"), login("ana", 200));
  expect(again.body.subscription.id).toBe(id);

  await call(`events/subscriptions/${id}/state`, { desiredState: "removed" });
  await waitFor(async () => {
    expect(inbox.requests.at(-1)?.path).toMatch(/\/remove$/);
  });
  expect(fixture.subscriptions().some((row) => row.url === active.callbackUrl)).toBe(false);
});

it("ends the subscription when the server says it is over", async () => {
  const created = await call("events/subscriptions", request("over"), login("ana"));
  const { id } = created.body.subscription;
  await waitFor(async () => {
    expect((await current(id)).observedState).toBe("active");
  });
  const { callbackUrl } = await current(id);
  const row = fixture.subscriptions().find(({ url }) => url === callbackUrl)!;
  await fixture.sendControl(row.id, {
    type: "terminated",
    error: { code: -32012, message: "Forbidden" },
  });
  await waitFor(async () => {
    expect((await current(id)).observedState).toBe("terminated");
  });
  await call(`events/subscriptions/${id}/state`, { desiredState: "removed" });
});

it("asks for a login, and only for an MCPJam URL", async () => {
  const signedOut = await call("events/subscriptions", request("nobody"));
  expect(signedOut.status).toBe(400);
  expect(signedOut.body.message).toBe("Sign in to MCPJam to use an MCPJam URL.");
  const run = await call("conformance/events", {
    serverId: SERVER_ID,
    hostedReceiver: { projectId: "p1" },
    checkIds: ["events-delivery-signature"],
  });
  expect(run.status).toBe(400);
  expect(run.body.error).toBe("Sign in to MCPJam to use an MCPJam URL.");
});

it("uses the newer login once the one it has expires", async () => {
  const created = await call("events/subscriptions", request("renew"), login("cy", -1));
  const { id } = created.body.subscription;
  expect((await current(id)).observedState).toBe("pending");
  await call("events/subscriptions", undefined, login("cy"));
  await waitFor(async () => {
    expect((await current(id)).observedState).toBe("active");
  });
  await call(`events/subscriptions/${id}/state`, { desiredState: "removed" });
});

it("tells when the inbox's feed can't be read, until it can again", async () => {
  const created = await call("events/subscriptions", request("feed"), login("dee"));
  const { id } = created.body.subscription;
  const expectRow = (row: object) =>
    waitFor(async () => expect(await current(id)).toMatchObject(row));
  await expectRow({ observedState: "active" });
  inbox.feedDown = true;
  await expectRow({
    observedState: "active",
    lastError: { kind: "callback_mcpjam_unavailable", retryable: true },
  });
  inbox.feedDown = false;
  await waitFor(async () => {
    expect(await current(id)).not.toHaveProperty("lastError");
  });
  await call(`events/subscriptions/${id}/state`, { desiredState: "removed" });
});

it("keeps retrying, instead of stopping, when the hosted app refuses", async () => {
  const created = await call(
    "events/subscriptions",
    request("elsewhere", "not-mine"),
    login("ana"),
  );
  const { id } = created.body.subscription;
  await waitFor(async () => {
    const row = await current(id, "not-mine");
    // Told as MCPJam's failure, not as the MCP server's.
    expect(row.lastError).toMatchObject({
      kind: "callback_mcpjam_unavailable",
      retryable: true,
    });
    expect(row.observedState).not.toBe("paused_auth");
  });
  await call(`events/subscriptions/${id}/state`, { desiredState: "removed" });
});

it("runs webhook checks at an MCPJam URL of the run's own", async () => {
  const opened: conformanceReceiver.HostedEventsConformanceReceiverOptions[] = [];
  const factory = vi
    .spyOn(conformanceReceiver, "createHostedEventsConformanceReceiver")
    .mockImplementation((options = {}) => {
      opened.push(options);
      return {
        ...openLocalConformanceReceiver(
          manager,
          SERVER_ID,
          `${base}/api/mcp/events/hooks/${SERVER_ID}`,
        ),
        inboxId: "test",
      };
    });
  try {
    const run = await call(
      "conformance/events",
      {
        serverId: SERVER_ID,
        hostedReceiver: { projectId: "p1" },
        checkIds: ["events-receiver-consent"],
        targets: {
          webhook: {
            eventName: EVENT,
            arguments: { document_id: "run" },
            trigger: { kind: "wait" },
          },
        },
        waitForEventMs: 500,
      },
      login("ana"),
    );
    expect(run.status).toBe(200);
    expect(run.body.result.checks).toEqual([
      expect.objectContaining({ id: "events-receiver-consent", status: "passed" }),
    ]);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.endpoint!.url).toMatch(
      /\/api\/web\/events-relay\/run\/p1\/[a-z2-7]{26}$/,
    );
  } finally {
    factory.mockRestore();
  }
});

import { expect, it, vi } from "vitest";
import { PlatformApiClient } from "../../src/platform/index.js";

it("scopes report subscriptions in the URL and keeps receiver credentials in the subscribe body", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => Response.json({}));
  const client = new PlatformApiClient({
    baseUrl: "https://platform.test/api/v1",
    getAuth: () => "token",
    fetch,
  });
  const scope = {
    projectId: "p/1",
    reportId: "r/1",
    name: "report.published" as const,
  };
  const callback = {
    mode: "webhook" as const,
    url: "https://receiver.test/webhooks",
  };
  const delivery = { ...callback, secret: "test-secret" };
  await client.getReportEventStatus();
  await client.subscribeReportEvents({
    ...scope,
    delivery,
    cursor: null,
    ttlMs: null,
    maxAgeMs: 0,
  });
  await client.unsubscribeReportEvents({ ...scope, delivery: callback });
  const calls = fetch.mock.calls.map(([target, init]) => ({
    path: new URL(String(target)).pathname,
    method: init?.method,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  }));
  const path = "/api/v1/projects/p%2F1/reports/r%2F1/event-subscriptions";
  expect(calls).toEqual([
    { path: "/api/v1/report-event-status", method: "GET" },
    {
      path,
      method: "POST",
      body: {
        name: scope.name,
        delivery,
        cursor: null,
        ttlMs: null,
        maxAgeMs: 0,
      },
    },
    {
      path: `${path}/unsubscribe`,
      method: "POST",
      body: { name: scope.name, delivery: callback },
    },
  ]);
});

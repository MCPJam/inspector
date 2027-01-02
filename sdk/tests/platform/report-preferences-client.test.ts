import { expect, it, vi } from "vitest";
import {
  PlatformApiClient,
  type PlatformReportPreferences,
} from "../../src/platform/index.js";

it("sends only a partial preference update and can clear a default explicitly", async () => {
  const current: PlatformReportPreferences = {
    projectId: null,
    hostIds: [],
    sessionsPerGoal: 2,
    judgeModel: null,
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => Response.json(current));
  const client = new PlatformApiClient({
    baseUrl: "https://platform.test/api/v1",
    getAuth: () => "token",
    fetch,
  });
  await expect(client.getReportPreferences()).resolves.toEqual(current);
  await expect(
    client.updateReportPreferences({ judgeModel: null, hostIds: [] })
  ).resolves.toEqual(current);
  const calls = fetch.mock.calls.map(([target, init]) => [
    new URL(String(target)).pathname,
    init?.method,
    init?.body ? JSON.parse(String(init.body)) : null,
  ]);
  expect(calls).toEqual([
    ["/api/v1/report-preferences", "GET", null],
    ["/api/v1/report-preferences", "PATCH", { judgeModel: null, hostIds: [] }],
  ]);
});

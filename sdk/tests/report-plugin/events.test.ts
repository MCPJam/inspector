import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport, McpServer } from "@modelcontextprotocol/server";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { PlatformApiError } from "../../src/platform/errors.js";
import {
  registerReportEvents,
  reportWebhooksAvailable,
} from "../../src/internal/report-plugin/events.js";

const result = z.looseObject({});
const grant = {
  resultType: "complete" as const,
  id: "sub_fixture",
  refreshBefore: "2026-12-10T12:00:00.000Z",
  cursor: null,
  truncated: false,
};
const ref = { projectId: "p", reportId: "r" };
const dest = { mode: "webhook" as const, url: "https://receiver.example/qa" };
const secret = "whsec_" + Buffer.alloc(32, 17).toString("base64");
function backend() {
  return {
    subscribeReportEvents: vi.fn().mockResolvedValue(grant),
    unsubscribeReportEvents: vi
      .fn()
      .mockResolvedValue({ resultType: "complete" }),
    getReportEventStatus: vi.fn(),
  };
}

describe("Reports event publisher", () => {
  it("advertises only when the caller's real deployment has a working webhook sender", async () => {
    const api = backend();
    for (const value of [false, true]) {
      api.getReportEventStatus.mockResolvedValueOnce({ webhook: value });
      expect(await reportWebhooksAvailable(() => api)).toBe(value);
    }
    api.getReportEventStatus.mockRejectedValueOnce(new Error("unsupported"));
    expect(await reportWebhooksAvailable(() => api)).toBe(false);
  });
  it("allows a cold capability lookup and shares only same-deployment, same-bearer HTTP hints", async () => {
    const api = backend();
    api.getReportEventStatus
      .mockImplementationOnce(async ({ signal }: { signal: AbortSignal }) => {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 3100);
          signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(new Error("timed out"));
            },
            { once: true }
          );
        });
        return { webhook: true };
      })
      .mockResolvedValue({ webhook: false });
    const scope = { baseUrl: "https://first.example", token: "test-one" };
    expect(
      await Promise.all([
        reportWebhooksAvailable(() => api, scope),
        reportWebhooksAvailable(() => api, scope),
      ])
    ).toEqual([true, true]);
    expect(
      await reportWebhooksAvailable(() => api, { ...scope, token: "test-two" })
    ).toBe(false);
    expect(
      await reportWebhooksAvailable(() => api, {
        ...scope,
        baseUrl: "https://second.example",
      })
    ).toBe(false);
    expect(api.getReportEventStatus).toHaveBeenCalledTimes(3);
  });
  it("lists without enrolling, delegates the scoped tuple on refresh and stop, and refuses other delivery modes", async () => {
    const server = new McpServer({ name: "reports-test", version: "1" });
    const api = backend();
    registerReportEvents(server, () => api);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const responses: unknown[] = [];
    const send = b.send.bind(b);
    b.send = async (message, options) => {
      if ("result" in message) responses.push(message.result);
      await send(message, options);
    };
    const client = new Client({ name: "host-test", version: "1" });
    await server.connect(b);
    try {
      await client.connect(a);
      expect(responses).toContainEqual(
        expect.objectContaining({
          capabilities: expect.objectContaining({
            events: {},
            extensions: expect.objectContaining({
              "io.modelcontextprotocol/events": {},
            }),
          }),
        })
      );
      expect(client.getServerCapabilities()?.extensions).toHaveProperty(
        "io.modelcontextprotocol/events"
      );
      const list = await client.request(
        { method: "events/list", params: {} },
        result
      );
      expect(
        z
          .object({
            events: z.array(
              z.object({ name: z.string(), delivery: z.array(z.string()) })
            ),
          })
          .parse(list).events
      ).toEqual([
        { name: "report.review_required", delivery: ["webhook"] },
        { name: "report.published", delivery: ["webhook"] },
      ]);
      expect(api.subscribeReportEvents).not.toHaveBeenCalled();
      const params = {
        name: "report.review_required",
        arguments: ref,
        delivery: { ...dest, secret },
        ttlMs: 60000,
      };
      for (let i = 0; i < 2; i++) {
        const response = await client.request(
          { method: "events/subscribe", params },
          result
        );
        expect(response).toMatchObject({
          id: grant.id,
          refreshBefore: grant.refreshBefore,
          cursor: null,
          truncated: false,
        });
        expect(api.subscribeReportEvents).toHaveBeenLastCalledWith({
          ...ref,
          name: params.name,
          delivery: params.delivery,
          ttlMs: 60000,
        });
      }
      await expect(
        client.request(
          {
            method: "events/subscribe",
            params: { ...params, delivery: { ...dest, secret: "invalid" } },
          },
          result
        )
      ).rejects.toThrow();
      await expect(
        client.request(
          {
            method: "events/subscribe",
            params: { ...params, delivery: { mode: "poll" } },
          },
          result
        )
      ).rejects.toMatchObject({
        code: -32026,
        data: { feature: "deliveryMode", value: "poll" },
      });
      await expect(
        client.request(
          {
            method: "events/subscribe",
            params: { ...params, name: "report.missing" },
          },
          result
        )
      ).rejects.toMatchObject({ code: -32023, data: { kind: "event" } });
      await expect(
        client.request({ method: "events/poll", params: {} }, result)
      ).rejects.toThrow();
      expect(api.subscribeReportEvents).toHaveBeenCalledTimes(2);
      for (const [upstream, expected] of [
        ["timeout", "timeout"],
        ["private-response", "challenge_failed"],
      ]) {
        api.subscribeReportEvents.mockRejectedValueOnce(
          new PlatformApiError("private body", "VALIDATION_ERROR", {
            status: 400,
            details: { code: "CALLBACK_ENDPOINT_ERROR", reason: upstream },
          })
        );
        await expect(
          client.request({ method: "events/subscribe", params }, result)
        ).rejects.toMatchObject({ code: -32027, data: { reason: expected } });
      }
      await client.request(
        {
          method: "events/unsubscribe",
          params: { name: params.name, arguments: ref, delivery: dest },
        },
        result
      );
      expect(api.unsubscribeReportEvents).toHaveBeenCalledWith({
        name: params.name,
        ...ref,
        delivery: dest,
      });
    } finally {
      await client.close();
      await server.close();
    }
  });
});

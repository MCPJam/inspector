/**
 * Hosted Events conformance receiver adapter.
 *
 * Implements the SDK's `EventsConformanceReceiverPort` against an isolated,
 * ephemeral inbox on the `events-inbox` Worker (`hooks.mcpjam.com` or
 * `EVENTS_INBOX_URL`). Every run mints its own random 26-char base32 inbox id
 * and allocates slots with `conformance: true, dispatch: false`, so test
 * deliveries never touch normal project feeds, Playground chats, or saved
 * automations.
 */

import { setTimeout as sleep } from "node:timers/promises";
import type {
  EventsConformanceReceiverPort,
  ReceiverObservation,
  ReceiverRejection,
} from "@mcpjam/sdk";
import { getEventsInboxAdminToken, getEventsInboxUrl } from "./config.js";
import { adminInboxEndpoint, type InboxEndpoint } from "./inbox-endpoint.js";
import { randomInboxId } from "./inbox-id.js";

const DEFAULT_TIMEOUT_MS = 15_000;
const CONFORMANCE_BINDING_KEY = "0".repeat(64);

export interface HostedConformanceReceiverOptions {
  baseUrl?: string;
  adminToken?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  inboxId?: string;
  /** Replaces the Worker's admin API, for the local app's relay. */
  endpoint?: InboxEndpoint;
}

export interface HostedEventsConformanceReceiver
  extends EventsConformanceReceiverPort {
  readonly inboxId: string;
  close(): Promise<void>;
}

export function isHostedEventsConformanceReceiverConfigured(): boolean {
  return Boolean(getEventsInboxAdminToken());
}

export function createHostedEventsConformanceReceiver(
  options: HostedConformanceReceiverOptions = {},
): HostedEventsConformanceReceiver {
  const baseUrl = (options.baseUrl ?? getEventsInboxUrl()).replace(/\/+$/, "");
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const inboxId = options.inboxId ?? randomInboxId();
  const endpoint =
    options.endpoint ?? adminInboxEndpoint({ ...options, inboxId });
  const allocatedSlots = new Set<string>();
  const insecure = !baseUrl.startsWith("https://");

  async function adminRequest<T>(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const credential = await endpoint.headers();
    if (!credential) {
      throw new Error(
        "Hosted webhook conformance receiver is not configured (EVENTS_INBOX_ADMIN_TOKEN missing).",
      );
    }
    const headers: Record<string, string> = {
      ...credential,
      accept: "application/json",
    };
    let serialized: string | undefined;
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      serialized = JSON.stringify(body);
    }
    const response = await doFetch(`${endpoint.url}${path}`, {
      method,
      headers,
      ...(serialized !== undefined ? { body: serialized } : {}),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Error(
        `Hosted webhook receiver refused redirect (${response.status})`,
      );
    }
    if (!response.ok) {
      const refused = response.status === 401 || response.status === 403;
      throw new Error(
        `Hosted webhook receiver request failed (HTTP ${response.status}${
          refused ? `, ${endpoint.refusal}` : ""
        })`,
      );
    }
    return (await response.json()) as T;
  }

  async function fetchSlotData(slotId: string): Promise<{
    observations: ReceiverObservation[];
    rejections: ReceiverRejection[];
    redirectHits: string[];
  }> {
    return adminRequest(
      "GET",
      `/slots/${slotId}/conformance-observations`,
    );
  }

  return {
    inboxId,
    origin: new URL(baseUrl).origin,
    insecure,
    observationPollIntervalMs: 500,
    async allocateSlot(args) {
      const result = await adminRequest<{
        slotId: string;
        callbackUrl: string;
        secret: string;
      }>("POST", `/slots`, {
        logicalSubscriptionId: args.logicalSubscriptionId,
        projectId: `conf_${inboxId}`,
        bindingKey: CONFORMANCE_BINDING_KEY,
        dispatch: false,
        conformance: true,
        idempotencyKey: args.idempotencyKey,
        pendingTtlMs: args.pendingTtlMs ?? 5 * 60 * 1000,
      });
      allocatedSlots.add(result.slotId);
      return result;
    },
    async reconcile(slotId, serverSubscriptionId) {
      await adminRequest("POST", `/slots/${slotId}/reconcile`, {
        serverSubscriptionId,
      });
    },
    async removeSlot(slotId) {
      await adminRequest("POST", `/slots/${slotId}/remove`, {});
      allocatedSlots.delete(slotId);
    },
    async refuseChallenge(slotId) {
      await adminRequest(
        "POST",
        `/slots/${slotId}/conformance-probe`,
        { refuseChallenge: true },
      );
    },
    async redirect(slotId) {
      await adminRequest(
        "POST",
        `/slots/${slotId}/conformance-probe`,
        { redirect: true },
      );
    },
    async waitForObservation(slotId, after, deadlineMs, signal) {
      const remaining = () => Math.max(0, deadlineMs - Date.now());
      const credential = await endpoint.headers();
      if (!credential || !remaining() || signal?.aborted) return;
      const timeout = AbortSignal.timeout(Math.min(65_000, remaining()));
      const url = `${endpoint.url}/slots/${slotId}/conformance-stream?after=${after}`;
      try {
        const response = await doFetch(url, {
          headers: {
            ...credential,
            accept: "text/event-stream",
          },
          redirect: "manual",
          signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
        });
        const reader = response.body?.getReader();
        if (reader) {
          try {
            // This stream is only a wake-up. Always grade the stored evidence.
            const decoder = new TextDecoder();
            let buffer = "";
            while (response.ok && !signal?.aborted && remaining()) {
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              if (/(^|\n)data:/.test(buffer)) return;
              buffer = buffer.slice(-16);
            }
          } finally {
            await reader.cancel();
          }
        }
      } catch {
        if (signal?.aborted || !remaining()) return;
        // A dropped stream falls back to the stored evidence after a short wait.
      }
      try {
        await sleep(Math.min(500, remaining()), undefined, { signal });
      } catch (error) {
        if (!signal?.aborted) throw error;
      }
    },
    async getObservations(slotId) {
      if (!slotId) return [];
      const data = await fetchSlotData(slotId);
      return data.observations;
    },
    async getRejections(slotId) {
      if (!slotId) return [];
      const data = await fetchSlotData(slotId);
      return data.rejections;
    },
    async getRedirectHits(slotId) {
      if (!slotId) return [];
      const data = await fetchSlotData(slotId);
      return data.redirectHits;
    },
    async close() {
      const slots = [...allocatedSlots];
      await Promise.allSettled(
        slots.map((slotId) =>
          adminRequest("POST", `/slots/${slotId}/remove`, {}),
        ),
      );
      allocatedSlots.clear();
    },
  };
}

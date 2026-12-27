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
import { randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  EventsConformanceReceiverPort,
  ReceiverObservation,
  ReceiverRejection,
} from "@mcpjam/sdk";
import {
  EVENTS_INBOX_ADMIN_TOKEN_HEADER,
  getEventsInboxAdminToken,
  getEventsInboxUrl,
} from "./config.js";

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const DEFAULT_TIMEOUT_MS = 15_000;
const CONFORMANCE_BINDING_KEY = "0".repeat(64);

function randomBase32Id(): string {
  const bytes = randomBytes(16);
  let output = "";
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    buffer = (buffer << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  }
  return output;
}

export interface HostedConformanceReceiverOptions {
  baseUrl?: string;
  adminToken?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  inboxId?: string;
}

export interface HostedEventsConformanceReceiver
  extends EventsConformanceReceiverPort {
  readonly inboxId: string;
  close(): Promise<void>;
}

/** What a slot was told to answer. The Worker repeats it in each reply. */
interface SlotProbe {
  answerEvents?: unknown;
  answerChallenge?: unknown;
  /** Set when the slot counts the visits to its redirect target. */
  trapUrl?: string;
}

interface SlotData {
  observations: ReceiverObservation[];
  rejections: ReceiverRejection[];
  redirectHits: string[];
  probe?: SlotProbe & { ended?: boolean; tooManyPosts?: boolean };
}

/** The Worker sends `null` for a header that a delivery did not have. */
function withoutNulls(observation: ReceiverObservation): ReceiverObservation {
  const { contentType, webhookId, subscriptionIdHeader } = observation;
  return {
    ...observation,
    contentType: contentType ?? undefined,
    webhookId: webhookId ?? undefined,
    subscriptionIdHeader: subscriptionIdHeader ?? undefined,
  };
}

export function isHostedEventsConformanceReceiverConfigured(): boolean {
  return Boolean(getEventsInboxAdminToken());
}

export function createHostedEventsConformanceReceiver(
  options: HostedConformanceReceiverOptions = {},
): HostedEventsConformanceReceiver {
  const baseUrl = (options.baseUrl ?? getEventsInboxUrl()).replace(/\/+$/, "");
  const adminToken = options.adminToken ?? getEventsInboxAdminToken();
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const inboxId = options.inboxId ?? randomBase32Id();
  const allocatedSlots = new Set<string>();
  const probes = new Map<string, SlotProbe>();
  let trapWorks: Promise<void> | undefined;
  const origin = new URL(baseUrl).origin;
  const insecure = !baseUrl.startsWith("https://");

  async function adminRequest<T>(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<T> {
    if (!adminToken) {
      throw new Error(
        "Hosted webhook conformance receiver is not configured (EVENTS_INBOX_ADMIN_TOKEN missing).",
      );
    }
    const headers: Record<string, string> = {
      [EVENTS_INBOX_ADMIN_TOKEN_HEADER]: adminToken,
      accept: "application/json",
    };
    let serialized: string | undefined;
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      serialized = JSON.stringify(body);
    }
    const response = await doFetch(`${baseUrl}${path}`, {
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
      throw new Error(
        `Hosted webhook receiver request failed (HTTP ${response.status})`,
      );
    }
    return (await response.json()) as T;
  }

  const allocateSlot: EventsConformanceReceiverPort["allocateSlot"] = async (
    args,
  ) => {
    const result = await adminRequest<{
      slotId: string;
      callbackUrl: string;
      secret: string;
    }>("POST", `/admin/i/${inboxId}/slots`, {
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
  };

  /**
   * A Worker that is too old says OK to an answer it does not know, and its
   * reply lacks it. Such a URL accepts everything, so what a server does there
   * shows nothing.
   */
  function requireProbe(wanted: SlotProbe, got: SlotProbe = {}) {
    for (const key of Object.keys(wanted) as (keyof SlotProbe)[]) {
      if (got[key] === undefined || !isDeepStrictEqual(got[key], wanted[key])) {
        throw new Error(
          `the webhook receiver at ${origin} does not have the answer this check set, so it may run an older version`,
        );
      }
    }
  }

  function setProbe(slotId: string, probe: Record<string, unknown>) {
    return adminRequest<SlotProbe>(
      "POST",
      `/admin/i/${inboxId}/slots/${slotId}/conformance-probe`,
      probe,
    );
  }

  async function setAnswer(slotId: string, answer: SlotProbe) {
    // As it goes over the wire, to compare with what comes back.
    const sent = JSON.parse(JSON.stringify(answer)) as SlotProbe;
    requireProbe(sent, await setProbe(slotId, { ...sent }));
    probes.set(slotId, { ...probes.get(slotId), ...sent });
  }

  async function setTrap(slotId: string): Promise<string> {
    const reply = await setProbe(slotId, { trap: true });
    const trapUrl = reply.trapUrl ?? "";
    requireProbe({ trapUrl }, reply);
    probes.set(slotId, { ...probes.get(slotId), trapUrl });
    return trapUrl;
  }

  async function fetchSlotData(slotId: string): Promise<SlotData> {
    const data = await adminRequest<SlotData>(
      "GET",
      `/admin/i/${inboxId}/slots/${slotId}/conformance-observations`,
    );
    const wanted = probes.get(slotId);
    if (wanted) {
      if (data.probe?.ended) {
        throw new Error(
          `the webhook receiver at ${origin} ended this check's URL before the check was done`,
        );
      }
      requireProbe(wanted, data.probe);
      if (data.probe?.tooManyPosts) {
        throw new Error(
          `the server sent more webhooks to one URL than the webhook receiver at ${origin} keeps`,
        );
      }
    }
    return data;
  }

  /**
   * A check passes a server that never visits a redirect's target. So visit
   * one first, the way a client does after a 302 and after a 307, and see that
   * each visit counts. `close` removes the slot.
   */
  async function testTrap(): Promise<void> {
    const { slotId } = await allocateSlot({
      logicalSubscriptionId: `conformance_${randomUUID()}`,
      idempotencyKey: randomUUID(),
    });
    const url = await setTrap(slotId);
    let counted = 0;
    for (const method of ["GET", "POST"]) {
      const visit = await doFetch(url, {
        method,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      await visit.body?.cancel();
      const { redirectHits } = await fetchSlotData(slotId);
      if (redirectHits.length <= counted) {
        throw new Error(
          `the webhook receiver at ${origin} did not count a ${method} to the target of its redirects`,
        );
      }
      counted = redirectHits.length;
    }
  }

  return {
    inboxId,
    origin,
    insecure,
    observationPollIntervalMs: 500,
    allocateSlot,
    async reconcile(slotId, serverSubscriptionId) {
      await adminRequest("POST", `/admin/i/${inboxId}/slots/${slotId}/reconcile`, {
        serverSubscriptionId,
      });
    },
    async removeSlot(slotId) {
      await adminRequest("POST", `/admin/i/${inboxId}/slots/${slotId}/remove`, {});
      allocatedSlots.delete(slotId);
      probes.delete(slotId);
    },
    async refuseChallenge(slotId) {
      await setProbe(slotId, { refuseChallenge: true });
    },
    async redirect(slotId) {
      await setProbe(slotId, { redirect: true });
    },
    // Neither sends a `statusText`: HTTP/2 has none, and the Worker takes none.
    async answerEvents(slotId, { status, headers, body }, scope) {
      await setAnswer(slotId, {
        answerEvents: { status, scope, headers, body },
      });
    },
    async answerChallenge(slotId, { status, headers, body }) {
      await setAnswer(slotId, { answerChallenge: { status, headers, body } });
    },
    async trapUrl(slotId) {
      trapWorks ??= testTrap();
      try {
        await trapWorks;
      } catch (error) {
        // The next check tries again: this may have been a passing problem.
        trapWorks = undefined;
        throw error;
      }
      return setTrap(slotId);
    },
    async waitForObservation(slotId, after, deadlineMs, signal) {
      const remaining = () => Math.max(0, deadlineMs - Date.now());
      if (!adminToken || !remaining() || signal?.aborted) return;
      const timeout = AbortSignal.timeout(Math.min(65_000, remaining()));
      const url = `${baseUrl}/admin/i/${inboxId}/slots/${slotId}/conformance-stream?after=${after}`;
      try {
        const response = await doFetch(url, {
          headers: {
            [EVENTS_INBOX_ADMIN_TOKEN_HEADER]: adminToken,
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
      return data.observations.map(withoutNulls);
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
          adminRequest("POST", `/admin/i/${inboxId}/slots/${slotId}/remove`, {}),
        ),
      );
      allocatedSlots.clear();
    },
  };
}

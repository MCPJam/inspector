/**
 * Follows one relayed inbox's feed, so deliveries to an MCPJam webhook URL
 * land in the local app as they arrive.
 *
 * The stream replays everything after the last entry read, and closes when its
 * token ends, so reconnecting from that entry misses nothing. A delivery made
 * while this computer sleeps or its login has expired waits in the inbox.
 */

import { setTimeout as sleep } from "node:timers/promises";
import { computeBackoffMs, InboxBackpressureError } from "@mcpjam/sdk/events";
import { z } from "zod";
import { logger } from "../../utils/logger.js";
import type { RelayInboxClient } from "./hosted-relay.js";

const RECONNECT_MS = 1_000;
const MAX_BACKOFF_MS = 15_000;
/** The inbox sends a keepalive every 25 s; silence means a dead connection. */
const SILENCE_MS = 60_000;

const feedEntrySchema = z.object({
  seq: z.number(),
  kind: z.string(),
  slotId: z.string().nullable(),
  logicalSubscriptionId: z.string().nullable(),
  eventId: z.string().optional(),
  name: z.string().optional(),
  timestamp: z.string().optional(),
  data: z.unknown().optional(),
  cursor: z.string().nullish(),
  error: z
    .object({
      code: z.number(),
      message: z.string(),
      data: z.unknown().optional(),
    })
    .nullish(),
  receivedAt: z.number(),
  quarantineReason: z.string().optional(),
  afterRemoval: z.boolean().optional(),
});
export type HostedFeedEntry = z.infer<typeof feedEntrySchema>;

export interface HostedRelayFeedOptions {
  inbox: Pick<RelayInboxClient, "feedAccess" | "problem">;
  onEntry: (entry: HostedFeedEntry) => Promise<void>;
  /** `failure` changed: deliveries wait in the inbox until the feed opens. */
  onDown: () => void;
  /** The feed opened again after failing, so the relay works again too. */
  onRecovered: () => void;
}

export class HostedRelayFeed {
  private after = 0;
  private following: AbortController | undefined;
  /** Set from the second failure in a row: one dropped connection is normal. */
  failure: { kind: string; at: number } | undefined;

  constructor(private readonly options: HostedRelayFeedOptions) {}

  /** Start or stop reading. Starting again resumes after the last entry. */
  follow(wanted: boolean): void {
    if (wanted === Boolean(this.following)) return;
    this.following?.abort();
    this.failure = undefined;
    this.following = wanted ? new AbortController() : undefined;
    if (this.following) void this.run(this.following.signal);
  }

  private async run(signal: AbortSignal): Promise<void> {
    let failures = 0;
    while (!signal.aborted) {
      let pauseMs = RECONNECT_MS;
      try {
        await this.read(signal, () => {
          this.failure = undefined;
          if (failures > 0) this.options.onRecovered();
          failures = 0;
        });
      } catch (error) {
        if (signal.aborted) return;
        failures += 1;
        pauseMs = computeBackoffMs(failures, MAX_BACKOFF_MS);
        if (failures > 1) this.fail(error);
        logger.debug("[events-relay] feed interrupted", {
          failures,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      try {
        await sleep(pauseMs, undefined, { signal });
      } catch {
        return; // Only `follow(false)` ends the wait early.
      }
    }
  }

  private fail(error: unknown): void {
    const { inbox, onDown } = this.options;
    const kind = error instanceof InboxBackpressureError
      ? "inbox_backpressure"
      : (inbox.problem ?? "callback_mcpjam_unavailable");
    if (this.failure?.kind === kind) return;
    this.failure = { kind, at: Date.now() };
    onDown();
  }

  private async read(signal: AbortSignal, onOpen: () => void): Promise<void> {
    const access = await this.options.inbox.feedAccess();
    const url = new URL(access.streamUrl);
    url.searchParams.set("after", String(this.after));
    const silent = new AbortController();
    const silence = setTimeout(() => silent.abort(), SILENCE_MS);
    try {
      const response = await fetch(url, {
        headers: {
          authorization: `Bearer ${access.token}`,
          accept: "text/event-stream",
        },
        redirect: "error",
        signal: AbortSignal.any([signal, silent.signal]),
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`The event feed answered HTTP ${response.status}`);
      }
      onOpen();
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        silence.refresh();
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) await this.take(frame);
      }
    } finally {
      clearTimeout(silence);
      silent.abort(); // Also closes a stream that an unreadable frame left open.
    }
  }

  /** One SSE frame. Named ones only announce a close, or dispatch state. */
  private async take(frame: string): Promise<void> {
    const data = /^data: (.*)$/m.exec(frame)?.[1];
    if (!data || /^event:/m.test(frame)) return;
    const parsed = feedEntrySchema.safeParse(JSON.parse(data));
    if (!parsed.success) {
      logger.warn("[events-relay] skipped an unreadable feed entry", {
        issue: parsed.error.issues[0]?.path.join("."),
      });
      return;
    }
    await this.options.onEntry(parsed.data);
    this.after = Math.max(this.after, parsed.data.seq);
  }
}

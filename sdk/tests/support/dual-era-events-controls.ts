import { setTimeout as delay } from "node:timers/promises";
import {
  FIXTURE_TIMINGS,
  type FixtureSwitches,
} from "./dual-era-events-switches.js";
import type { FixtureEventOccurrence } from "./dual-era-events.js";

interface Observation {
  at: number;
  kind: string;
  eventId?: string;
  subscriptionId?: string;
  status?: number;
  triggerId?: number;
}

/** A bounded timeline for QA. Never record callback URLs, headers or bodies. */
export class FixtureControls {
  private readonly lifetime = new AbortController();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private readonly observations: Observation[] = [];
  private sequence = 0;
  private pending = 0;

  constructor(private readonly switches: FixtureSwitches) {}

  get signal() {
    return this.lifetime.signal;
  }

  get manual() {
    return (
      !!this.switches.eventsTool ||
      FIXTURE_TIMINGS.some((name) => this.switches[name] !== undefined)
    );
  }

  record(kind: string, details: Omit<Observation, "kind" | "at"> = {}) {
    this.observations.push({ at: Date.now(), kind, ...details });
    if (this.observations.length > 1000) this.observations.shift();
  }

  snapshot() {
    return {
      observations: this.observations.slice(),
      pendingTimers: this.timers.size,
      pendingTools: this.pending,
    };
  }

  after(ms: number, callback: () => void) {
    if (this.signal.aborted) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      callback();
    }, ms);
    timer.unref();
    this.timers.add(timer);
  }

  async trigger(publish: () => FixtureEventOccurrence, signal: AbortSignal) {
    const triggerId = ++this.sequence;
    this.record("trigger", { triggerId });
    const reply = (message: string) => {
      this.record("reply", { triggerId });
      return message;
    };
    const { eventsTool, eventsDelayMs } = this.switches;
    if (eventsTool === "stall") {
      const until = AbortSignal.any([signal, this.signal]);
      this.pending++;
      try {
        await delay(15_000, undefined, { signal: until });
      } catch (error) {
        if (!until.aborted) throw error;
        this.record("cancelled", { triggerId });
        throw error;
      } finally {
        this.pending--;
      }
      return reply("tool completed late");
    }
    if (eventsTool === "missing") return reply("no event scheduled");
    if (eventsDelayMs) {
      this.after(eventsDelayMs, publish);
      return reply("event scheduled");
    }
    return reply(`emitted ${publish().eventId}`);
  }

  close() {
    this.lifetime.abort();
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}

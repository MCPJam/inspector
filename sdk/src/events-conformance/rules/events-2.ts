/**
 * events-2: "The server MUST send periodic keepalive messages on the push
 * stream". Lean model: `sdk/verification/Conformance/Events2.lean`.
 */
import { isKind, openStream } from "./reading.js";
import { RuleCouldNotRun, type EventsRuleCheck } from "./types.js";

export interface Events2Observation {
  /** The stream was confirmed with `notifications/events/active`. */
  opened: boolean;
  /** The granted `heartbeatMs`, or null when it is not a positive whole number. */
  grantMs: number | null;
  heartbeat: boolean;
  /** The longest time the open stream carried no message. */
  silentMs: number;
}

/** What the check suggests, so a server that honors it is judged in seconds. */
const SUGGESTED_HEARTBEAT_MS = 1_000;
/** Three of a longer interval is more than a run should wait for one check. */
const LONGEST_GRANT_MS = 60_000;
/** Shorter silence than this can be the network, not the server. */
const SHORTEST_WATCH_MS = 500;

export const events2: EventsRuleCheck<Events2Observation> = {
  id: "events-2",
  title: "Idle Stream Heartbeats",
  description:
    "When no events arrive on a push stream, the server must send regular heartbeat messages to show the stream is still open.",
  specLines: "367",
  modes: ["push"],

  async observe(ctx) {
    const { stream, active } = await openStream(ctx, {
      ...ctx.target,
      cursor: null,
      heartbeatMs: SUGGESTED_HEARTBEAT_MS,
    });
    if (!active) {
      return { opened: false, grantMs: null, heartbeat: false, silentMs: 0 };
    }
    const granted = active.params.heartbeatMs;
    const grantMs =
      typeof granted === "number" && Number.isInteger(granted) && granted > 0
        ? granted
        : null;
    if (grantMs !== null && grantMs > LONGEST_GRANT_MS) {
      throw new RuleCouldNotRun(
        `the server granted a ${grantMs} ms heartbeat interval, too long to wait for`
      );
    }
    const quietMs =
      grantMs === null
        ? ctx.eventWaitMs
        : Math.max(3 * grantMs, SHORTEST_WATCH_MS);
    // An event restarts the silence, so a stream gets two full windows.
    const deadline = active.at + 2 * quietMs;
    let index = stream.messages.indexOf(active) + 1;
    let last = active.at;
    let silentMs = 0;
    for (;;) {
      const left = Math.min(last + quietMs, deadline) - Date.now();
      const next = await stream.waitFor(() => true, left, index);
      silentMs = Math.max(silentMs, (next?.at ?? Date.now()) - last);
      if (next && isKind("heartbeat")(next)) {
        return { opened: true, grantMs, heartbeat: true, silentMs };
      }
      if (!next) break;
      last = next.at;
      index += 1;
    }
    if (stream.end || ctx.signal.aborted) {
      throw new RuleCouldNotRun("the stream ended before it was quiet");
    }
    return { opened: true, grantMs, heartbeat: false, silentMs };
  },

  grade({ opened, grantMs, heartbeat, silentMs }) {
    if (!opened) {
      return { verdict: "could-not-run", message: "the stream never opened" };
    }
    if (heartbeat) {
      return {
        verdict: "passed",
        message: `notifications/events/heartbeat arrived${grantMs === null ? "" : ` (heartbeatMs ${grantMs})`}`,
      };
    }
    if (grantMs === null || grantMs <= 0) {
      return {
        verdict: "could-not-run",
        message:
          "notifications/events/active grants no heartbeatMs, so there is no interval to wait for",
      };
    }
    return silentMs >= 3 * grantMs
      ? {
          verdict: "failed",
          message: `no message for ${silentMs} ms, and three times the granted heartbeatMs is ${3 * grantMs} ms (SSE comments are not messages)`,
        }
      : {
          verdict: "could-not-run",
          message: `the stream was never quiet for three times the granted heartbeatMs of ${grantMs}`,
        };
  },
};

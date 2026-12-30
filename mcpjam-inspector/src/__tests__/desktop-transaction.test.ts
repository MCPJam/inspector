import { serializeEnvelope, type Envelope } from "@sentry/core";
import { expect, it, vi } from "vitest";
import { withSentryBoundary } from "../../shared/strict-sentry.js";
import {
  captureDesktopStartup,
  desktopRoutes,
  desktopTransaction,
} from "../strict-sentry.js";
import { desktopOperation } from "../../shared/desktop-operation.js";
const captureEvent = vi.hoisted(() => vi.fn());
vi.mock("@sentry/electron/main", () => ({ captureEvent }));

it.each(["ok", "failed"])(
  "preserves the startup link at serialization but keeps capture off pending quota (%s)",
  async (outcome) => {
    const row = desktopOperation.parse({
      trace_schema_version: 1,
      operation: "desktop.start",
      os: "darwin",
      desktop_release: "3.37.1",
      trace_id: "11111111111141118111111111111111",
      span_id: "8123456789abcdef",
      outcome,
      durationMs: 234,
    });
    captureDesktopStartup(row);
    expect(captureEvent).not.toHaveBeenCalled();
    const wire: string[] = [];
    const transport = withSentryBoundary(
      {
        async send(envelope: Envelope) {
          wire.push(String(serializeEnvelope(envelope)));
        },
        async flush() {
          return true;
        },
      },
      () => ({
        routes: desktopRoutes,
        platform: "javascript",
        environment: "prod",
        release: "3.37.1",
      }),
      () => false,
    );
    await transport.send([
      {},
      [
        [
          { type: "transaction" },
          {
            ...desktopTransaction(row, 10000),
            request: { url: "PRIVATE" },
            extra: { token: "PRIVATE" },
          },
        ],
      ],
    ]);
    expect(wire).toHaveLength(1);
    expect(wire[0]).not.toContain("PRIVATE");
    const sent = JSON.parse(wire[0].split("\n")[2]);
    expect(sent).toMatchObject({
      transaction: "desktop.start",
      timestamp: 10,
      start_timestamp: 9.766,
      contexts: {
        trace: {
          trace_id: row.trace_id,
          span_id: row.span_id,
          status: outcome === "ok" ? "ok" : "internal_error",
        },
      },
      spans: [],
    });
  },
);

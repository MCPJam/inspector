import { NodeClient, defaultStackParser } from "@sentry/node";
import type { Envelope } from "@sentry/core";
import { expect, it } from "vitest";
import { withSentryBoundary } from "../../../shared/strict-sentry.js";
import { strictServerSentryOptions } from "../strict-sentry-options.js";

it("titles an unhandled fatal at the Node transport without sending its text", async () => {
  const sent: Envelope[] = [];
  const client = new NodeClient({
    dsn: "https://public@example.invalid/1",
    integrations: [],
    stackParser: defaultStackParser,
    transport: () =>
      withSentryBoundary(
        {
          send: async (envelope: Envelope) => {
            sent.push(envelope);
            return {};
          },
          flush: async () => true,
        },
        strictServerSentryOptions,
        () => false,
      ),
  });
  client.init();
  try {
    const error = new Error("PRIVATE_SENTINEL");
    error.stack = "Error: PRIVATE_SENTINEL";
    client.captureException(error, {
      originalException: error,
      captureContext: { level: "fatal" },
      mechanism: { handled: false, type: "auto.node.onuncaughtexception" },
    });
    await client.flush(1000);
    expect(sent).toHaveLength(1);
    expect(sent[0][1][0][1]).toMatchObject({
      level: "fatal",
      exception: {
        values: [{ type: "Error", value: "process.uncaught_exception" }],
      },
      fingerprint: ["{{ default }}", "Error"],
    });
    expect(JSON.stringify(sent)).not.toContain("PRIVATE_SENTINEL");
  } finally {
    await client.close(1000);
  }
});

import { checkProperty } from "@mcpjam/testing/property";
import { expect, it } from "vitest";
import {
  restrictSentryEnvelope,
  type SentryBoundaryOptions,
} from "../src/internal/telemetry.js";

const event = "process.uncaught_exception";
const secret = "PRIVATE_SENTINEL";
const uncaught = "auto.node.onuncaughtexception";
const file = "server/index.ts";

it("only titles generic stackless Inspector fatals from approved evidence", async () => {
  const { saw } = await checkProperty(
    (draw) => {
      const server = draw.pick([true, false]);
      const node = draw.pick([true, false]);
      const approved = draw.pick([true, false]);
      const fatal = draw.pick([true, false]);
      const owned = draw.pick([true, false]);
      const type = draw.pick(["Error", "TypeError"]);
      const mechanism = draw.pick([
        { type: uncaught, handled: false },
        { type: uncaught, handled: true },
        { type: uncaught, handled: undefined },
        { type: uncaught + secret, handled: false },
      ]);
      const options: SentryBoundaryOptions = {
        inspectorServer: server,
        platform: node ? "node" : "javascript",
        diagnosticFields: { event: approved ? [event] : [] },
        files: [file],
      };
      const exception = {
        type,
        value: secret,
        mechanism: { ...mechanism, data: { secret } },
        stacktrace: {
          frames: [{ filename: owned ? file : secret, lineno: 1 }],
        },
      };
      const payload = {
        level: fatal ? "fatal" : "error",
        exception: { values: [exception] },
        extra: { event: secret },
      };
      const envelope = { 0: {}, 1: [[{ type: "event" }, payload]] };
      restrictSentryEnvelope(envelope, options);
      const label =
        server &&
        node &&
        approved &&
        fatal &&
        !owned &&
        type === "Error" &&
        mechanism.type === uncaught &&
        mechanism.handled === false;
      draw.saw(label ? "labeled" : "unchanged");
      expect(envelope[1][0][1]).toMatchObject({
        exception: { values: [{ type, value: label ? event : type }] },
        fingerprint: ["{{ default }}", type],
      });
      expect(JSON.stringify(envelope)).not.toContain(secret);
      expect(JSON.stringify(envelope)).not.toContain("mechanism");
    },
    { everyCase: true, maxCases: 256, maxMs: 100 }
  );
  expect(saw).toEqual({ labeled: 1, unchanged: 255 });
});

it("prefers an approved capture event and keeps the existing code and explicit fingerprint", () => {
  const captured = "process.unhandled_rejection";
  for (const code of [undefined, "TIMEOUT"]) {
    const payload = {
      level: "fatal",
      extra: { event: captured, code },
      exception: {
        values: [
          {
            type: "Error",
            mechanism: { type: uncaught, handled: false },
          },
        ],
      },
    };
    const envelope = { 0: {}, 1: [[{ type: "event" }, payload]] };
    restrictSentryEnvelope(envelope, {
      inspectorServer: true,
      platform: "node",
      diagnosticFields: { event: [captured, event], code: ["TIMEOUT"] },
    });
    expect(envelope[1][0][1]).toMatchObject({
      exception: { values: [{ type: "Error", value: code ?? captured }] },
      fingerprint: [
        "{{ default }}",
        "Error",
        captured,
        ...(code ? [code] : []),
      ],
    });
  }
});

import { describe, expect, it } from "vitest";
import { enableMockTelemetry } from "../test/support/mock-telemetry.js";

// Assert only presence. A failed test must never print an inherited credential.
function realSendersConfigured() {
  return [
    "AXIOM_TOKEN",
    "JAMOS_INSPECTOR_KEY",
    "SENTRY_DSN",
    "POSTHOG_KEY",
  ].some((name) => Boolean(process.env[name]));
}

it("opts server fixtures out even when a developer shell enables tracking", () => {
  expect(process.env.MCPJAM_TELEMETRY_DISABLED === "1").toBe(true);
  expect(realSendersConfigured()).toBe(false);
});

describe("positive controls", () => {
  enableMockTelemetry();

  it("enables only explicit mock configuration", () => {
    expect(process.env.MCPJAM_TELEMETRY_DISABLED).toBeUndefined();
    expect(process.env.DO_NOT_TRACK).toBeUndefined();
    expect(realSendersConfigured()).toBe(false);
  });
});

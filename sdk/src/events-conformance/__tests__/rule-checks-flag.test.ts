import { afterEach, describe, expect, it, vi } from "vitest";
import type { MCPClientManager } from "../../mcp-client-manager/index.js";
import { CHATGPT_PROFILE_ID } from "../../events/profiles.js";
import { CONFORMANCE_EVENTS_ENV, conformanceEventsEnabled } from "../flag.js";
import {
  EVENTS_RULE_CHECK_IDS,
  eventsConformanceCheckIds,
} from "../rule-checks.js";
import { runEventsConformance } from "../runner.js";
import { EVENTS_CHECK_IDS } from "../types.js";

/** A manager no rule check may touch: reading anything from it throws. */
const untouchable = new Proxy(
  {},
  {
    get(_target, property) {
      throw new Error(`the manager was used (${String(property)})`);
    },
  }
) as MCPClientManager;

/** A connected server, enough for the original `chatgpt-readiness-transport` check. */
const connected = {
  ensureEventsSupport: async () => ({
    declared: true,
    source: "capabilities.events",
    handshakeObserved: true,
  }),
  getNegotiatedProtocolVersion: () => "2025-11-25",
  getInitializationInfo: () => ({
    protocolVersion: "2025-11-25",
    transport: "streamable-http",
  }),
  listServerEvents: async () => ({ events: [] }),
} as unknown as MCPClientManager;

const original = {
  serverId: "srv",
  profile: CHATGPT_PROFILE_ID,
  checkIds: ["chatgpt-readiness-transport" as const],
  __suppressTelemetry: true,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("MCPJAM_CONFORMANCE_EVENTS_ENABLED", () => {
  it.each([undefined, "", "0", "false", "yes", "on"])(
    "is off for %j",
    (value) => {
      expect(conformanceEventsEnabled({ [CONFORMANCE_EVENTS_ENV]: value })).toBe(
        false
      );
    }
  );

  it.each(["1", "true", "TRUE", " true "])("is on for %j", (value) => {
    expect(conformanceEventsEnabled({ [CONFORMANCE_EVENTS_ENV]: value })).toBe(
      true
    );
  });

  it("reads the process environment by default", () => {
    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "1");
    expect(conformanceEventsEnabled()).toBe(true);
    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "0");
    expect(conformanceEventsEnabled()).toBe(false);
  });
});

describe("the check set a run uses", () => {
  it("is the original checks when off and only the rule checks when on", () => {
    expect(eventsConformanceCheckIds(false)).toBe(EVENTS_CHECK_IDS);
    expect(eventsConformanceCheckIds(true)).toBe(EVENTS_RULE_CHECK_IDS);
    const originals = new Set<string>(EVENTS_CHECK_IDS);
    expect(EVENTS_RULE_CHECK_IDS.filter((id) => originals.has(id))).toEqual([]);
  });

  it("follows the environment variable when the caller does not say", () => {
    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "1");
    expect(eventsConformanceCheckIds()).toBe(EVENTS_RULE_CHECK_IDS);
    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "");
    expect(eventsConformanceCheckIds()).toBe(EVENTS_CHECK_IDS);
  });
});

describe("runEventsConformance", () => {
  it("runs the original checks when the flag is off", async () => {
    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "");
    const result = await runEventsConformance({ ...original, manager: connected });
    expect(result.checks.map((check) => check.id)).toEqual([
      "chatgpt-readiness-transport",
    ]);
  });

  it("runs only the rule checks when the flag is on", async () => {
    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "1");
    const result = await runEventsConformance({
      manager: connected,
      serverId: "srv",
      profile: CHATGPT_PROFILE_ID,
      __suppressTelemetry: true,
    });
    expect(result.checks.map((check) => check.id)).toEqual([
      ...EVENTS_RULE_CHECK_IDS,
    ]);
    expect(result.target).toBe("srv");
    // The server speaks 2025-11-25, which these rules do not cover.
    for (const check of result.checks) {
      expect(check).toMatchObject({
        status: "skipped",
        skipReason: "not-applicable",
      });
    }
  });

  it("lets the caller's own answer win over the environment", async () => {
    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "1");
    const off = await runEventsConformance({
      ...original,
      manager: connected,
      ruleChecks: false,
    });
    expect(off.checks.map((check) => check.id)).toEqual([
      "chatgpt-readiness-transport",
    ]);

    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "");
    const on = await runEventsConformance({
      manager: connected,
      serverId: "srv",
      profile: CHATGPT_PROFILE_ID,
      ruleChecks: true,
      __suppressTelemetry: true,
    });
    expect(on.checks.map((check) => check.id)).toEqual([
      ...EVENTS_RULE_CHECK_IDS,
    ]);
  });

  it("refuses an original check id when the flag is on", async () => {
    await expect(
      runEventsConformance({
        ...original,
        manager: untouchable,
        ruleChecks: true,
      })
    ).rejects.toThrow(
      "Unknown rule check id: chatgpt-readiness-transport. Only the rule checks run while MCPJAM_CONFORMANCE_EVENTS_ENABLED is on."
    );
  });
});

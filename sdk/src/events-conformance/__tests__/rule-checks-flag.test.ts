import { afterEach, describe, expect, it, vi } from "vitest";
import type { MCPClientManager } from "../../mcp-client-manager/index.js";
import { CHATGPT_PROFILE_ID } from "../../events/profiles.js";
import {
  CONFORMANCE_EVENTS_ENV,
  CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV,
  conformanceEventsEnabled,
  conformanceEventsPushAndShouldsEnabled,
} from "../flag.js";
import {
  EVENTS_RULE_CHECK_CATALOG,
  EVENTS_RULE_CHECK_IDS,
  EVENTS_RULE_CHECKS,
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

/** The checks behind the second switch: two that need push, two SHOULD rules. */
const PUSH_AND_SHOULDS = ["events-1", "events-2", "events-22", "events-23"];

/** The rule checks a run uses while that switch is off. */
const ALWAYS_ON = EVENTS_RULE_CHECK_IDS.filter(
  (id) => !PUSH_AND_SHOULDS.includes(id)
);

const rules = {
  manager: connected,
  serverId: "srv",
  profile: CHATGPT_PROFILE_ID,
  ruleChecks: true,
  __suppressTelemetry: true,
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("MCPJAM_CONFORMANCE_EVENTS_ENABLED", () => {
  it.each([undefined, "", "0", "false", "yes", "on"])(
    "is off for %j",
    (value) => {
      expect(
        conformanceEventsEnabled({ [CONFORMANCE_EVENTS_ENV]: value })
      ).toBe(false);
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
    expect(eventsConformanceCheckIds(true, true)).toBe(EVENTS_RULE_CHECK_IDS);
    const originals = new Set<string>(EVENTS_CHECK_IDS);
    expect(EVENTS_RULE_CHECK_IDS.filter((id) => originals.has(id))).toEqual([]);
  });

  it("follows the environment variable when the caller does not say", () => {
    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "1");
    vi.stubEnv(CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV, "1");
    expect(eventsConformanceCheckIds()).toBe(EVENTS_RULE_CHECK_IDS);
    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "");
    expect(eventsConformanceCheckIds()).toBe(EVENTS_CHECK_IDS);
  });
});

describe("runEventsConformance", () => {
  it("runs the original checks when the flag is off", async () => {
    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "");
    const result = await runEventsConformance({
      ...original,
      manager: connected,
    });
    expect(result.checks.map((check) => check.id)).toEqual([
      "chatgpt-readiness-transport",
    ]);
  });

  it("runs only the rule checks when the flag is on", async () => {
    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "1");
    vi.stubEnv(CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV, "1");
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
      pushAndShoulds: true,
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

describe("MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS", () => {
  const isOn = (value: string | undefined) =>
    conformanceEventsPushAndShouldsEnabled({
      MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS: value,
    });

  it.each([undefined, "", "0", "false", "yes", "on"])(
    "is off for %j",
    (value) => {
      expect(isOn(value)).toBe(false);
    }
  );

  it.each(["1", "true", "TRUE", " true "])("is on for %j", (value) => {
    expect(isOn(value)).toBe(true);
  });

  it("is its own switch: the first one does not turn it on", () => {
    vi.stubEnv(CONFORMANCE_EVENTS_ENV, "1");
    expect(conformanceEventsPushAndShouldsEnabled()).toBe(false);
    vi.stubEnv(CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV, "1");
    expect(conformanceEventsPushAndShouldsEnabled()).toBe(true);
  });
});

describe("the push-only and the SHOULD rule checks", () => {
  it("are the checks that only read push, and the ones for a SHOULD rule", () => {
    const idsOf = (checks: readonly { id: string }[]) =>
      checks.map(({ id }) => id);
    expect(
      idsOf(EVENTS_RULE_CHECK_CATALOG.filter((check) => check.pushOnly))
    ).toEqual(["events-1", "events-2"]);
    expect(
      idsOf(EVENTS_RULE_CHECKS.filter((check) => check.strength === "SHOULD"))
    ).toEqual(["events-22", "events-23"]);
    expect(
      idsOf(EVENTS_RULE_CHECK_CATALOG.filter((check) => check.pushOrShould))
    ).toEqual(PUSH_AND_SHOULDS);
  });

  it("are not among a run's ids until the switch is on", () => {
    expect(eventsConformanceCheckIds(true, false)).toEqual(ALWAYS_ON);
    expect(eventsConformanceCheckIds(true)).toEqual(ALWAYS_ON);
    vi.stubEnv(CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV, "1");
    expect(eventsConformanceCheckIds(true)).toBe(EVENTS_RULE_CHECK_IDS);
  });

  it("leave the original checks as they are", () => {
    expect(eventsConformanceCheckIds(false, false)).toBe(EVENTS_CHECK_IDS);
    expect(eventsConformanceCheckIds(false, true)).toBe(EVENTS_CHECK_IDS);
  });

  it("stay out of a run while the switch is off", async () => {
    const result = await runEventsConformance(rules);
    expect(result.checks.map((check) => check.id)).toEqual(ALWAYS_ON);
  });

  it("run when the environment or the caller turns the switch on", async () => {
    vi.stubEnv(CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV, "1");
    const byEnvironment = await runEventsConformance(rules);
    expect(byEnvironment.checks.map((check) => check.id)).toEqual([
      ...EVENTS_RULE_CHECK_IDS,
    ]);

    // The caller's own answer wins over the environment, both ways.
    const callerOff = await runEventsConformance({
      ...rules,
      pushAndShoulds: false,
    });
    expect(callerOff.checks.map((check) => check.id)).toEqual(ALWAYS_ON);
    vi.stubEnv(CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV, "");
    const callerOn = await runEventsConformance({
      ...rules,
      pushAndShoulds: true,
    });
    expect(callerOn.checks.map((check) => check.id)).toEqual([
      ...EVENTS_RULE_CHECK_IDS,
    ]);
  });

  it("are refused by name while the switch is off, before the server is used", async () => {
    await expect(
      runEventsConformance({
        ...rules,
        manager: untouchable,
        checkIds: ["events-22", "events-3", "events-1"],
      })
    ).rejects.toThrow(
      "events-1, events-22 are off by default. Set MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS=1 to run the push-only and SHOULD checks."
    );
  });
});

describe("Events rule check labels", () => {
  it("explains every check when its row is expanded", () => {
    const missing = EVENTS_RULE_CHECK_CATALOG.filter(
      (check) => !check.description?.trim()
    );
    expect(missing.map((check) => check.id)).toEqual([]);
  });

  it("hold no URL, because the backend saves a bare http:// as [REDACTED]", () => {
    const titles = EVENTS_RULE_CHECK_CATALOG.map(({ title }) => title);
    expect(titles.filter((title) => /https?:\/\//i.test(title))).toEqual([]);
  });
});

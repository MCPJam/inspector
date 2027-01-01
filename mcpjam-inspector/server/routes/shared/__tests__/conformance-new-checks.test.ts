import { afterEach, describe, expect, it, vi } from "vitest";

const { configs } = vi.hoisted(() => ({
  configs: [] as Array<{ suite: string; config: unknown }>,
}));

vi.mock("@mcpjam/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mcpjam/sdk")>();
  // Each stand-in records the config the run function hands the SDK and
  // finishes at once, so no suite ever dials anything.
  const recording = (suite: string, result: unknown) =>
    class {
      constructor(config: unknown) {
        configs.push({ suite, config });
      }
      run() {
        return Promise.resolve(result);
      }
    };
  return {
    ...actual,
    MCPConformanceTest: recording("protocol", { passed: true, checks: [] }),
    MCPAppsConformanceTest: recording("apps", { passed: true, checks: [] }),
    MCPTasksConformanceTest: recording("tasks", { passed: true, checks: [] }),
    OAuthConformanceTest: recording("oauth", { passed: true, steps: [] }),
  };
});

import {
  runAppsConformance,
  runProtocolConformance,
  runTasksConformance,
  startOAuthConformance,
} from "../conformance.js";
import { clearAllSessions } from "../../../services/conformance-oauth-sessions.js";

const URL = "https://example.test/mcp";
const REDIRECT = "https://inspector.example/oauth/callback/debug";

afterEach(() => {
  configs.length = 0;
  clearAllSessions();
});

type NewChecks = { newChecks?: boolean };

/** Each suite's run function, given what a caller says about the flag. */
const SUITES = [
  [
    "protocol",
    (flag: NewChecks) =>
      runProtocolConformance({
        serverUrl: URL,
        protocolVersion: "2026-07-28",
        ...flag,
      } as Parameters<typeof runProtocolConformance>[0]),
  ],
  ["apps", (flag: NewChecks) => runAppsConformance({ url: URL, ...flag })],
  ["tasks", (flag: NewChecks) => runTasksConformance({ url: URL, ...flag })],
  [
    "oauth",
    (flag: NewChecks) =>
      startOAuthConformance({
        defaultServerUrl: URL,
        redirectUrl: REDIRECT,
        ...flag,
      }),
  ],
] as const;

async function newChecksOf(suite: string, run: () => Promise<unknown>) {
  await run().catch(() => undefined);
  const recorded = configs.find((entry) => entry.suite === suite);
  expect(recorded).toBeDefined();
  return (recorded?.config as { __newChecks?: unknown }).__newChecks;
}

describe("checks behind conformance-new-checks", () => {
  it.each(SUITES)(
    "%s leaves them out when the caller says nothing",
    async (suite, run) => {
      // Hosted API runs, scheduled runs and the bench worker call this way.
      expect(await newChecksOf(suite, () => run({}))).toBe(false);
    },
  );

  it.each(SUITES)(
    "%s leaves them out when the flag is off",
    async (suite, run) => {
      expect(await newChecksOf(suite, () => run({ newChecks: false }))).toBe(
        false,
      );
    },
  );

  it.each(SUITES)("%s runs them when the flag is on", async (suite, run) => {
    expect(await newChecksOf(suite, () => run({ newChecks: true }))).toBe(true);
  });

  it("does not let a config's own __newChecks turn them on", async () => {
    expect(
      await newChecksOf("apps", () =>
        runAppsConformance({ url: URL, __newChecks: true }),
      ),
    ).toBe(false);
    configs.length = 0;
    expect(
      await newChecksOf("tasks", () =>
        runTasksConformance({ url: URL, __newChecks: true }),
      ),
    ).toBe(false);
  });
});

/**
 * `--checks` on `mcpjam events conformance` takes the ids of the check set the
 * run will use: the original checks, or only the rule checks when
 * `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on. The push-only and the SHOULD rule
 * checks also wait for `MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS`.
 */

import assert from "node:assert/strict";
import test from "node:test";
import {
  CONFORMANCE_EVENTS_ENV,
  CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV,
  EVENTS_RULE_CHECK_IDS,
} from "@mcpjam/sdk";
import { startEventsFixture } from "../../sdk/tests/support/events-fixture.js";
import {
  missesReceiver,
  parseConformanceCheckIds,
  renderEventsConformanceTable,
} from "../src/lib/events-conformance.js";
import { httpTarget, jsonOf, runCli } from "./support/task-cli-harness.js";

/** Run with the two switches set as given. `undefined` unsets one. */
function withFlag<T>(
  value: string | undefined,
  run: () => T,
  pushAndShoulds?: string,
): T {
  const wanted = {
    [CONFORMANCE_EVENTS_ENV]: value,
    [CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV]: pushAndShoulds,
  };
  const before = Object.keys(wanted).map(
    (name) => [name, process.env[name]] as const,
  );
  const set = (name: string, to: string | undefined) => {
    if (to === undefined) delete process.env[name];
    else process.env[name] = to;
  };
  for (const [name, to] of Object.entries(wanted)) set(name, to);
  try {
    return run();
  } finally {
    for (const [name, to] of before) set(name, to);
  }
}

/** The rule checks a run uses while the second switch is off. */
const ALWAYS_ON = EVENTS_RULE_CHECK_IDS.filter(
  (id) => !["events-1", "events-2", "events-22", "events-23"].includes(id),
);

test("--checks takes the original ids while the flag is off", () => {
  withFlag(undefined, () => {
    assert.deepEqual(
      parseConformanceCheckIds(["events-list-shape,events-poll-delivery"]),
      ["events-list-shape", "events-poll-delivery"],
    );
    assert.equal(parseConformanceCheckIds([]), undefined);
    assert.throws(
      () => parseConformanceCheckIds(["events-1"]),
      /Unknown check id: events-1\. Known: events-capability-declared, /,
    );
  });
});

test("--checks refuses the original ids while the flag is on", () => {
  withFlag("1", () => {
    assert.throws(
      () => parseConformanceCheckIds(["events-list-shape"]),
      /Unknown check id: events-list-shape\. Known: events-3, /,
    );
    assert.deepEqual(parseConformanceCheckIds(["events-3"]), ["events-3"]);
    assert.equal(parseConformanceCheckIds([]), undefined);
  });
});

test("--checks takes a push-only or a SHOULD id only while their switch is on", () => {
  withFlag("1", () => {
    for (const id of ["events-2", "events-22"]) {
      assert.throws(() => parseConformanceCheckIds([id]), {
        message: `${id} is off by default. Set MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS=1 to run the push-only and SHOULD checks.`,
      });
    }
    assert.throws(
      () =>
        parseConformanceCheckIds(["events-3,events-23", "events-1,events-23"]),
      /events-23, events-1 are off by default\./,
    );
    // The other checks need no second switch.
    assert.deepEqual(parseConformanceCheckIds(["events-3,events-5"]), [
      "events-3",
      "events-5",
    ]);
  });
  withFlag(
    "1",
    () => {
      assert.deepEqual(parseConformanceCheckIds(["events-22,events-1"]), [
        "events-22",
        "events-1",
      ]);
      assert.throws(
        () => parseConformanceCheckIds(["events-list-shape"]),
        /Unknown check id: events-list-shape\. Known: events-1, /,
      );
    },
    "1",
  );
  // The second switch alone does nothing: the original checks still run.
  withFlag(
    undefined,
    () => {
      assert.throws(
        () => parseConformanceCheckIds(["events-1"]),
        /Unknown check id: events-1\. Known: events-capability-declared, /,
      );
    },
    "1",
  );
});

test("--checks names the ids of the set it was given", () => {
  const ruleChecks = ["events-1", "events-2"];
  assert.deepEqual(
    parseConformanceCheckIds(["events-2, events-1", "events-2"], ruleChecks),
    ["events-2", "events-1"],
  );
  assert.throws(
    () => parseConformanceCheckIds(["events-9", "events-list-shape"], ruleChecks),
    /Unknown check ids: events-9, events-list-shape\. Known: events-1, events-2/,
  );
});

test("the receiver advice follows the rule checks a run asks for", () => {
  const catalog = [
    { id: "events-2", needsReceiver: false },
    { id: "events-11", needsReceiver: true },
  ];
  assert.equal(missesReceiver(undefined, true, catalog), true);
  assert.equal(missesReceiver(["events-11"], true, catalog), true);
  assert.equal(missesReceiver(["events-2"], true, catalog), false);
  // The original checks keep their advice.
  assert.equal(missesReceiver(["events-list-shape"], false, catalog), true);
});

test("the table says WARN for a rule check that could not run, unless it needs setup", () => {
  const check = { strength: "MUST" as const, durationMs: 1, title: "t", message: "why" };
  const table = renderEventsConformanceTable({
    profile: "beta@c77b843",
    outcome: "incomplete",
    passed: false,
    overrides: [],
    target: "srv",
    durationMs: 1,
    checks: [
      { ...check, id: "events-1", status: "passed" },
      { ...check, id: "events-2", status: "failed" },
      { ...check, id: "events-3", status: "skipped", skipReason: "not-applicable" },
      { ...check, id: "events-4", status: "skipped", skipReason: "could-not-run" },
      {
        ...check,
        id: "events-6",
        status: "skipped",
        skipReason: "could-not-run",
        details: { missingInput: "login", missingInputMessage: "Log in, then run again." },
      },
      // An original check keeps its label.
      { ...check, id: "events-list-shape", status: "skipped", skipReason: "could-not-run" },
    ],
    summary: { passed: 1, failed: 1, warned: 0, skipped: 4 },
  });
  assert.match(table, /PASS {2}MUST {4}events-1 /);
  assert.match(table, /FAIL {2}MUST {4}events-2 /);
  assert.match(table, /SKIP {2}MUST {4}events-3 .*not-applicable: why/);
  assert.match(table, /WARN {2}MUST {4}events-4 .*could-not-run: why/);
  assert.match(table, /NEEDS SETUP {2}events-6 .*Log in, then run again\./);
  assert.match(table, /SKIP {2}MUST {4}events-list-shape/);
  assert.match(table, /\(1 passed, 1 failed, 1 warned, 3 skipped\)/);
});

test("the table shows the server's error when a check of what is off limits passes", () => {
  const check = { strength: "MUST" as const, status: "passed" as const, durationMs: 1, title: "t" };
  const table = renderEventsConformanceTable({
    profile: "beta@c77b843",
    outcome: "passed",
    passed: true,
    overrides: [],
    target: "srv",
    durationMs: 1,
    checks: [
      { ...check, id: "events-9", message: "an http:// URL was refused" },
      { ...check, id: "events-10", message: "refused with -32023: NotFound" },
    ],
    summary: { passed: 2, failed: 0, warned: 0, skipped: 0 },
  });
  assert.match(table, /PASS {2}MUST {4}events-9 +t$/m);
  assert.match(table, /PASS {2}MUST {4}events-10 +t — refused with -32023: NotFound$/m);
});

test("the flag makes the command run only the rule checks", async () => {
  const fixture = await startEventsFixture();
  const env = { [CONFORMANCE_EVENTS_ENV]: "1" };
  try {
    const run = await runCli(
      ["events", "conformance", ...httpTarget(fixture.url)],
      undefined,
      { env },
    );
    const result = jsonOf(run) as { checks: Array<{ id: string }> };
    assert.deepEqual(
      result.checks.map((check) => check.id),
      ALWAYS_ON,
    );

    const refused = await runCli(
      [
        "events",
        "conformance",
        "--checks",
        "events-list-shape",
        ...httpTarget(fixture.url),
      ],
      undefined,
      { env },
    );
    assert.notEqual(refused.exitCode, 0);
    assert.match(
      `${refused.stdout}${refused.stderr}`,
      /Unknown check id: events-list-shape\. Known: events-3, /,
    );

    const held = await runCli(
      [
        "events",
        "conformance",
        "--checks",
        "events-22",
        ...httpTarget(fixture.url),
      ],
      undefined,
      { env },
    );
    assert.notEqual(held.exitCode, 0);
    assert.match(
      `${held.stdout}${held.stderr}`,
      /events-22 is off by default\. Set MCPJAM_CONFORMANCE_EVENTS_PUSH_AND_SHOULDS=1/,
    );

    const allowed = await runCli(
      [
        "events",
        "conformance",
        "--checks",
        "events-2,events-22",
        ...httpTarget(fixture.url),
      ],
      undefined,
      { env: { ...env, [CONFORMANCE_EVENTS_PUSH_AND_SHOULDS_ENV]: "1" } },
    );
    assert.deepEqual(
      (jsonOf(allowed) as { checks: Array<{ id: string }> }).checks.map(
        (check) => check.id,
      ),
      ["events-2", "events-22"],
    );
  } finally {
    await fixture.close();
  }
});

test("--replay-limit reaches events-5, and stays within its bounds", async () => {
  const fixture = await startEventsFixture({ beta: true });
  const run = (extra: string[], env: Record<string, string>) =>
    runCli(
      ["events", "conformance", ...extra, ...httpTarget(fixture.url)],
      undefined,
      { env },
    );
  const on = { [CONFORMANCE_EVENTS_ENV]: "1" };
  const ownLimit = (replayLimit: number) => [
    "--check-inputs",
    JSON.stringify({ "events-5": { eventName: "", replayLimit } }),
  ];
  try {
    for (const [extra, message] of [
      [[], /no replay limit was given/],
      [["--replay-limit", "100"], /no trigger was picked, and it takes 101 /],
      [ownLimit(7), /no trigger was picked, and it takes 8 /],
    ] as const) {
      const result = jsonOf(await run(["--checks", "events-5", ...extra], on));
      const [check] = result.checks as Array<{ message: string }>;
      assert.match(check!.message, message);
    }
    for (const extra of [
      ["--replay-limit", "0"],
      ["--replay-limit", "1001"],
      ownLimit(1001),
    ]) {
      assert.equal((await run(extra, on)).exitCode, 2);
    }
    const off = await run(
      ["--checks", "events-list-shape", "--replay-limit", "5"],
      { [CONFORMANCE_EVENTS_ENV]: "0" },
    );
    assert.match(off.stderr, /--replay-limit has no effect/);
  } finally {
    await fixture.close();
  }
});

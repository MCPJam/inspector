/**
 * `--checks` on `mcpjam events conformance` takes the ids of the check set the
 * run will use: the original checks, or only the rule checks when
 * `MCPJAM_CONFORMANCE_EVENTS_ENABLED` is on.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { CONFORMANCE_EVENTS_ENV } from "@mcpjam/sdk";
import { startEventsFixture } from "../../sdk/tests/support/events-fixture.js";
import { parseConformanceCheckIds } from "../src/lib/events-conformance.js";
import { httpTarget, jsonOf, runCli } from "./support/task-cli-harness.js";

function withFlag<T>(value: string | undefined, run: () => T): T {
  const before = process.env[CONFORMANCE_EVENTS_ENV];
  if (value === undefined) delete process.env[CONFORMANCE_EVENTS_ENV];
  else process.env[CONFORMANCE_EVENTS_ENV] = value;
  try {
    return run();
  } finally {
    if (before === undefined) delete process.env[CONFORMANCE_EVENTS_ENV];
    else process.env[CONFORMANCE_EVENTS_ENV] = before;
  }
}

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
      /Unknown check id: events-list-shape\. No rule checks exist yet\. Unset MCPJAM_CONFORMANCE_EVENTS_ENABLED to run the original checks\./,
    );
    assert.equal(parseConformanceCheckIds([]), undefined);
  });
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

test("the flag makes the command run only the rule checks", async () => {
  const fixture = await startEventsFixture();
  const env = { [CONFORMANCE_EVENTS_ENV]: "1" };
  try {
    const run = await runCli(
      ["events", "conformance", ...httpTarget(fixture.url)],
      undefined,
      { env },
    );
    // No rule check exists yet, so the run establishes nothing.
    assert.equal(run.exitCode, 3, run.stderr);
    const result = jsonOf(run) as { outcome: string; checks: unknown[] };
    assert.equal(result.outcome, "incomplete");
    assert.deepEqual(result.checks, []);
    assert.match(
      run.stderr,
      /Outcome: incomplete \(0 passed, 0 failed, 0 warned, 0 skipped\)/,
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
      /Unknown check id: events-list-shape\. No rule checks exist yet\./,
    );
  } finally {
    await fixture.close();
  }
});
